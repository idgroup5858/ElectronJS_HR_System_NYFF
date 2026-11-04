const { app, BrowserWindow, Menu, Tray, dialog, nativeImage, shell, utilityProcess } = require('electron')
const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const netTcp = require('net')
const path = require('path')

/*
 * NYFF HR desktop (HR tizimining NYFF versiyasi — asli `ElectronJS_HR_System`): NestJS backend'ni (UI'ni ham o'zi
 * beradi) fon jarayonida ishlatadi va oynada ko'rsatadi. Davomat uzluksiz bo'lishi uchun: Windows bilan birga yashirin
 * ishga tushadi, oyna yopilsa tray'da qoladi, backend tushib qolsa qayta ko'tariladi. Boshqa kompyuterlar
 * http://<IP>:3001 orqali ulanadi. NYFF markaziga Kirish / Chiqish hodisalarini backend yuboradi (Sozlamalar → "NYFF").
 */
const APP_NAME = 'NYFF HR'
const DEFAULT_PORT = 3001
const API_TIMEOUT_MS = 90_000
// Kompyuter yonganda PostgreSQL servisi ilovadan keyin ko'tarilishi mumkin — shuncha kutiladi
const DB_WAIT_MS = 120_000
const RESTART_MIN_MS = 5_000
const RESTART_MAX_MS = 60_000

// PostgreSQL standart 5432 portida. Boshqa sozlama kerak bo'lsa — `config.json` dagi `db`.
// "localhost" o'rniga aniq manzillar: Node IPv4 yoki IPv6 ni tanlashi mumkin, ularda turli server bo'lishi mumkin.
const DB_DEFAULTS = {
  host: 'localhost',
  hosts: ['127.0.0.1', '::1'],
  ports: [5432],
  user: 'postgres',
  password: 'root',
  // asl "HR System" (`hr_system`) bilan bir kompyuterda bo'lsa ham aralashmasin
  database: 'hr_nyff',
}

// Test yoki ikkinchi nusxa uchun ma'lumotlar papkasini almashtirish (odatda bo'sh)
if (process.env.HR_DESKTOP_DATA_DIR) app.setPath('userData', process.env.HR_DESKTOP_DATA_DIR)

// NSIS yorlig'i bilan bir xil ID: aks holda Windows taskbar oynani yorliqdan alohida guruhlaydi.
app.setAppUserModelId('uz.idgroup.hr.nyff')

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

// Windows bilan birga ishga tushganda — oynasiz, faqat tray
const startHidden = process.argv.includes('--hidden')
const resourcesDir = app.isPackaged ? process.resourcesPath : path.join(__dirname, 'app-resources')
const frontendDir = path.join(resourcesDir, 'frontend')
const backendDir = path.join(resourcesDir, 'backend')

const userDir = app.getPath('userData')
// Backend ishchi papkasi: rasmlar shu yerda, chunki o'rnatish papkasiga (Program Files) yozib bo'lmaydi.
const dataDir = path.join(userDir, 'data')
const logDir = path.join(userDir, 'logs')
const configPath = path.join(userDir, 'config.json')
const iconPath = path.join(__dirname, 'logo.png')

let config = null
let backend = null
let backendReady = false
let restartDelay = RESTART_MIN_MS
let restartTimer = null
let splash = null
let mainWindow = null
let tray = null
let quitting = false
let hintShown = false
let logStream = null

// ------------------------------------------------------------------ sozlamalar va jurnal

function saveConfig() {
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2))
}

function loadConfig() {
  let loaded = {}
  try {
    loaded = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  } catch {
    // Birinchi ishga tushirish yoki buzilgan fayl — standart sozlamalar bilan qayta yoziladi.
  }
  const defaults = {
    port: DEFAULT_PORT,
    autoStart: true,
    jwtSecret: crypto.randomBytes(48).toString('hex'),
    // Rasmlar bazada. Papka faqat 0.1.0 dan yangilanganda kerak — undagi xodim rasmlari bir marta bazaga ko'chiriladi.
    storageDir: path.join(dataDir, 'storage'),
    db: {
      host: DB_DEFAULTS.host,
      port: null,
      user: DB_DEFAULTS.user,
      password: DB_DEFAULTS.password,
      database: DB_DEFAULTS.database,
    },
  }
  config = { ...defaults, ...loaded, db: { ...defaults.db, ...loaded.db } }
  if (JSON.stringify(config) !== JSON.stringify(loaded)) saveConfig()
}

function openLog() {
  fs.mkdirSync(logDir, { recursive: true })
  const current = path.join(logDir, 'backend.log')
  if (fs.existsSync(current)) fs.renameSync(current, path.join(logDir, 'backend.prev.log'))
  logStream = fs.createWriteStream(current, { flags: 'a' })
}

function log(line) {
  logStream?.write(`[${new Date().toISOString()}] ${line}\n`)
}

function logTail(lines = 15) {
  try {
    return fs
      .readFileSync(path.join(logDir, 'backend.log'), 'utf8')
      .replace(/\x1b\[[0-9;]*m/g, '')
      .trim()
      .split('\n')
      .slice(-lines)
      .join('\n')
  } catch {
    return ''
  }
}

// ------------------------------------------------------------------ PostgreSQL

function dbCandidates(db, lastWorking) {
  const hosts = db.host && db.host !== 'localhost' ? [db.host] : DB_DEFAULTS.hosts
  const ports = db.port ? [db.port] : DB_DEFAULTS.ports
  const list = []
  // Oldingi safar ishlagan manzil birinchi — lekin u endi ishlamasa, qolganlari ham sinaladi.
  if (lastWorking?.host && lastWorking?.port) list.push(lastWorking)
  for (const port of ports) for (const host of hosts) list.push({ host, port })
  return list.filter((c, i) => list.findIndex((o) => o.host === c.host && o.port === c.port) === i)
}

function describeDbError(error) {
  if (error.code === '28P01') return "parol noto'g'ri"
  if (error.code === 'ECONNREFUSED') return 'server ishlamayapti'
  if (/timeout/i.test(error.message)) return 'javob yo‘q'
  return `${error.code ?? ''} ${error.message}`.trim()
}

/**
 * Barcha manzil/port juftliklarini sinaydi va baza bo'lmasa yaratadi.
 * Server hali ko'tarilmagan bo'lsa (kompyuter endi yondi) — DB_WAIT_MS gacha kutadi;
 * parol noto'g'ri bo'lsa kutish befoyda — darhol xato.
 */
async function prepareDatabase(db, lastWorking) {
  const { Client } = require(path.join(backendDir, 'node_modules', 'pg'))
  const started = Date.now()

  for (;;) {
    const attempts = []
    for (const { host, port } of dbCandidates(db, lastWorking)) {
      const client = new Client({ host, port, user: db.user, password: db.password, database: 'postgres', connectionTimeoutMillis: 4000 })
      try {
        await client.connect()
      } catch (error) {
        attempts.push({ where: `${host.includes(':') ? `[${host}]` : host}:${port}`, reason: describeDbError(error), code: error.code })
        continue
      }
      try {
        const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [db.database])
        if (exists.rowCount === 0) {
          log(`database "${db.database}" not found — creating`)
          await client.query(`CREATE DATABASE "${db.database.replace(/"/g, '""')}"`)
        }
        log(`postgres ok on ${host}:${port}, database "${db.database}"`)
        return { host, port }
      } finally {
        await client.end().catch(() => {})
      }
    }

    const wrongPassword = attempts.some((a) => a.code === '28P01')
    if (wrongPassword || Date.now() - started > DB_WAIT_MS) {
      const checked = attempts.map((a) => `${a.where} — ${a.reason}`).join('\n')
      throw new Error(
        (wrongPassword
          ? `PostgreSQL topildi, lekin «${db.user}» foydalanuvchisi uchun parol to'g'ri kelmadi.`
          : "PostgreSQL'ga ulanib bo'lmadi. PostgreSQL servisi ishlayotganini tekshiring.") +
          `\n\nTekshirildi:\n${checked}\n\nSozlamalar: ${configPath}`,
      )
    }
    log(`postgres not ready yet: ${attempts.map((a) => `${a.where} ${a.reason}`).join('; ')}`)
    await new Promise((resolve) => setTimeout(resolve, 3000))
  }
}

// ------------------------------------------------------------------ backend

function ensurePortFree(port) {
  return new Promise((resolve, reject) => {
    const server = netTcp.createServer()
    server.once('error', (error) =>
      reject(
        error.code === 'EADDRINUSE'
          ? new Error(`${port}-port boshqa dastur tomonidan band (masalan, backend terminalda ishlab turgan bo'lishi mumkin). Uni to'xtatib, ${APP_NAME}ni qayta oching.`)
          : error,
      ),
    )
    server.once('listening', () => server.close(resolve))
    server.listen(port)
  })
}

function startBackend(dbTarget) {
  fs.mkdirSync(dataDir, { recursive: true })
  backendReady = false

  backend = utilityProcess.fork(path.join(backendDir, 'dist', 'main.js'), [], {
    cwd: dataDir,
    stdio: 'pipe',
    serviceName: 'NYFF HR Backend',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      TZ: 'Asia/Tashkent',
      PORT: String(config.port),
      DB_HOST: dbTarget.host,
      DB_PORT: String(dbTarget.port),
      DB_USER: config.db.user,
      DB_PASSWORD: config.db.password,
      DB_NAME: config.db.database,
      JWT_SECRET: config.jwtSecret,
      STORAGE_DIR: config.storageDir,
      UI_DIST: frontendDir,
    },
  })

  backend.stdout?.on('data', (chunk) => logStream?.write(chunk))
  backend.stderr?.on('data', (chunk) => logStream?.write(chunk))

  const current = backend
  current.on('exit', (code) => {
    log(`backend exited with code ${code}`)
    if (backend !== current) return
    backend = null
    backendReady = false
    updateTray()
    if (!quitting) scheduleRestart(dbTarget)
  })
}

/** Backend tushib qolsa — kutib (5 s → 60 s gacha oshib boradi) qayta ishga tushiriladi. */
function scheduleRestart(dbTarget) {
  clearTimeout(restartTimer)
  log(`restarting backend in ${restartDelay / 1000}s`)
  restartTimer = setTimeout(async () => {
    try {
      await ensurePortFree(config.port)
      startBackend(dbTarget)
      await waitForApi(API_TIMEOUT_MS)
      onBackendReady()
    } catch (error) {
      log(`restart failed: ${error.message}`)
      backend?.kill()
    }
  }, restartDelay)
  restartDelay = Math.min(restartDelay * 2, RESTART_MAX_MS)
}

function onBackendReady() {
  backendReady = true
  restartDelay = RESTART_MIN_MS
  log(`backend ready on port ${config.port}`)
  updateTray()
  if (mainWindow && mainWindow.webContents.getURL() === '') mainWindow.loadURL(appUrl())
}

function waitForApi(timeoutMs) {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (!backend) return reject(new Error('backend exited'))
      const req = http.get({ host: '127.0.0.1', port: config.port, path: '/api/health', timeout: 2000 }, (res) => {
        res.resume()
        if (res.statusCode === 200) resolve()
        else retry()
      })
      req.on('error', retry)
      req.on('timeout', () => req.destroy())
    }
    const retry = () => {
      if (Date.now() - started > timeoutMs) reject(new Error('timeout'))
      else setTimeout(attempt, 500)
    }
    attempt()
  })
}

async function startLocalBackend() {
  const dbTarget = await prepareDatabase(config.db, config.lastWorkingDb)
  if (config.lastWorkingDb?.host !== dbTarget.host || config.lastWorkingDb?.port !== dbTarget.port) {
    config.lastWorkingDb = dbTarget
    saveConfig()
  }
  await ensurePortFree(config.port)
  startBackend(dbTarget)
  try {
    await waitForApi(API_TIMEOUT_MS)
  } catch (error) {
    backend?.kill()
    throw new Error(`Backend javob bermadi: ${error.message}\n\n${logTail()}`)
  }
  onBackendReady()
}

/** Ishga tushmasa — sababi bilan oyna: qayta urinish / sozlamalar fayli / chiqish. */
async function bootBackend() {
  for (;;) {
    try {
      await startLocalBackend()
      return true
    } catch (error) {
      log(`backend not started: ${error.message}`)
      splash?.hide()
      const { response } = await dialog.showMessageBox({
        type: 'error',
        title: APP_NAME,
        message: `${APP_NAME} ishga tushmadi`,
        detail: `${error.message}\n\nJurnal: ${path.join(logDir, 'backend.log')}`,
        buttons: ['Qayta urinish', 'Sozlamalar faylini ochish', 'Chiqish'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      })
      if (response === 2) return false
      if (response === 1) shell.showItemInFolder(configPath)
      splash?.show()
    }
  }
}

// ------------------------------------------------------------------ oynalar va tray

function appUrl() {
  return `http://127.0.0.1:${config.port}/`
}

function createSplash() {
  splash = new BrowserWindow({
    width: 380,
    height: 220,
    frame: false,
    resizable: false,
    show: false,
    center: true,
    icon: iconPath,
    backgroundColor: '#ffffff',
  })
  splash.loadFile(path.join(__dirname, 'splash.html'))
  splash.once('ready-to-show', () => splash?.show())
}

function createMainWindow() {
  Menu.setApplicationMenu(null)

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    icon: iconPath,
    backgroundColor: '#0f1014',
    webPreferences: { contextIsolation: true, sandbox: true },
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  // Menyu yashirilgan, shuning uchun qayta yuklash va DevTools qo'lda ulanadi.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'F5') {
      mainWindow.webContents.reload()
      event.preventDefault()
    } else if (input.key === 'F12') {
      mainWindow.webContents.toggleDevTools()
      event.preventDefault()
    }
  })

  mainWindow.once('ready-to-show', () => {
    splash?.destroy()
    splash = null
    mainWindow.maximize()
    mainWindow.show()
  })

  // Oyna yopilsa dastur to'xtamaydi — terminal hodisalari qabul qilinishda davom etadi
  mainWindow.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    mainWindow.hide()
    if (!hintShown && tray) {
      hintShown = true
      tray.displayBalloon({
        iconType: 'info',
        title: APP_NAME,
        content: "Dastur fonda ishlashda davom etadi va terminal hodisalarini qabul qiladi. Ochish — tray'dagi belgi.",
      })
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (backendReady) mainWindow.loadURL(appUrl())
}

function showMainWindow() {
  if (!mainWindow) createMainWindow()
  else {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
}

function applyAutoStart() {
  // Dev rejimida electron.exe ni avtomatik ishga tushirishga yozib qo'ymaslik uchun
  if (!app.isPackaged) return
  app.setLoginItemSettings({ openAtLogin: config.autoStart, path: process.execPath, args: ['--hidden'] })
}

async function confirmQuit() {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: APP_NAME,
    message: `${APP_NAME} to'xtatilsinmi?`,
    detail:
      "To'xtatilsa, terminal hodisalari va Telegram xabarlari qabul qilinmaydi, boshqa kompyuterlar ham ulana olmaydi. " +
      "Dastur qayta ochilganda o'tkazib yuborilgan hodisalar terminaldan tortib olinadi.",
    buttons: ["To'xtatish", 'Bekor qilish'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  })
  if (response === 0) {
    quitting = true
    app.quit()
  }
}

function updateTray() {
  if (!tray) return
  const status = backendReady ? `ishlayapti (port ${config.port})` : 'ishga tushmoqda…'
  tray.setToolTip(`${APP_NAME} — ${status}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `${APP_NAME}: ${status}`, enabled: false },
      { type: 'separator' },
      { label: 'Ochish', click: showMainWindow },
      { label: 'Brauzerda ochish', enabled: backendReady, click: () => shell.openExternal(appUrl()) },
      { type: 'separator' },
      {
        label: 'Windows bilan birga ishga tushirish',
        type: 'checkbox',
        checked: config.autoStart,
        enabled: app.isPackaged,
        click: (item) => {
          config.autoStart = item.checked
          saveConfig()
          applyAutoStart()
        },
      },
      { label: 'Jurnal papkasi', click: () => shell.openPath(logDir) },
      { label: "Ma'lumotlar papkasi", click: () => shell.openPath(userDir) },
      { type: 'separator' },
      { label: "To'xtatish va chiqish", click: confirmQuit },
    ]),
  )
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }))
  tray.on('click', showMainWindow)
  updateTray()
}

// ------------------------------------------------------------------ hayot sikli

app.on('second-instance', showMainWindow)

app.on('before-quit', () => {
  quitting = true
  clearTimeout(restartTimer)
  backend?.kill()
})

// Hamma oyna yopilsa ham tray'da ishlashda davom etadi
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  openLog()
  loadConfig()
  log(`resources: ${resourcesDir}, data: ${userDir}, hidden: ${startHidden}`)
  createTray()
  applyAutoStart()
  if (!startHidden) createSplash()

  if (!(await bootBackend())) {
    quitting = true
    app.quit()
    return
  }

  if (startHidden) {
    splash?.destroy()
    splash = null
  } else {
    createMainWindow()
  }
})
