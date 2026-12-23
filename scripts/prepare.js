// UI (React) va backend (NestJS) ni build qilib, electron-builder `extraResources`
// sifatida oladigan `app-resources/` papkasiga joylaydi (ElectronJS_ERP_System bilan bir xil yo'l).
// NYFF versiyasi: `_NYFF` nusxalaridan (asl `ReactJS_HR_System` / `NestJS_HR_System` emas).
const { execSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const FRONTEND_SRC = path.resolve(ROOT, '..', 'ReactJS_HR_System_NYFF')
const BACKEND_SRC = path.resolve(ROOT, '..', 'NestJS_HR_System_NYFF')

const OUT = path.join(ROOT, 'app-resources')
const FRONTEND_OUT = path.join(OUT, 'frontend')
const BACKEND_OUT = path.join(OUT, 'backend')

function run(command, cwd) {
  console.log(`\n> ${command}\n  (${cwd})`)
  execSync(command, { cwd, stdio: 'inherit', shell: true })
}

function fail(message) {
  console.error(`\nPREPARE FAILED: ${message}`)
  process.exit(1)
}

for (const dir of [FRONTEND_SRC, BACKEND_SRC]) {
  if (!fs.existsSync(path.join(dir, 'package.json'))) fail(`project not found: ${dir}`)
}

fs.rmSync(OUT, { recursive: true, force: true })
fs.mkdirSync(BACKEND_OUT, { recursive: true })

// 1. UI — avval tiplar tekshiriladi, keyin build to'g'ridan-to'g'ri app-resources ga
run('npx tsc -b', FRONTEND_SRC)
run(`npx vite build --outDir "${FRONTEND_OUT}" --emptyOutDir`, FRONTEND_SRC)
if (!fs.existsSync(path.join(FRONTEND_OUT, 'index.html'))) fail('frontend index.html missing')

// 2. Backend. Loyihaning o'z `dist` papkasi dev'da ishlatiladi, shuning uchun
// natija vaqtinchalik tsconfig orqali boshqa joyga yoziladi.
const tsconfigPath = path.join(OUT, 'tsconfig.backend.json')
const posix = (p) => p.split(path.sep).join('/')
fs.writeFileSync(
  tsconfigPath,
  JSON.stringify(
    {
      extends: posix(path.join(BACKEND_SRC, 'tsconfig.json')),
      compilerOptions: {
        outDir: posix(path.join(BACKEND_OUT, 'dist')),
        rootDir: posix(path.join(BACKEND_SRC, 'src')),
        // Global tiplar (Express.Multer va h.k.) odatda tsconfig yonidagi node_modules/@types dan olinadi —
        // bu tsconfig boshqa papkada, shuning uchun backend loyihasinikiga yo'naltiriladi.
        typeRoots: [posix(path.join(BACKEND_SRC, 'node_modules', '@types'))],
        incremental: false,
        sourceMap: false,
      },
      include: [posix(path.join(BACKEND_SRC, 'src', '**', '*'))],
      exclude: [posix(path.join(BACKEND_SRC, 'src', '**', '*.spec.ts'))],
    },
    null,
    2,
  ),
)
// Nest CLI `--path` ni joriy papkaga nisbatan qidiradi.
run(`npx nest build --path "${path.relative(BACKEND_SRC, tsconfigPath)}"`, BACKEND_SRC)
fs.rmSync(tsconfigPath)

const mainJs = path.join(BACKEND_OUT, 'dist', 'main.js')
if (!fs.existsSync(mainJs)) fail('backend dist/main.js missing')
const migrations = path.join(BACKEND_OUT, 'dist', 'database', 'migrations')
if (!fs.existsSync(migrations) || !fs.readdirSync(migrations).some((f) => f.endsWith('.js'))) {
  fail('backend migrations missing')
}

for (const file of ['package.json', 'package-lock.json']) {
  fs.copyFileSync(path.join(BACKEND_SRC, file), path.join(BACKEND_OUT, file))
}
// `--legacy-peer-deps`: qulf faylidagi versiyalar aynan olinadi. Aks holda npm dev-kutubxonalarning (webpack) peer
// talabini internetdagi eng yangisi bilan solishtirib, "lock file not in sync" deb to'xtaydi.
run('npm ci --omit=dev --legacy-peer-deps --no-audit --no-fund', BACKEND_OUT)

for (const mod of ['@nestjs/core', 'typeorm', 'pg', 'bcrypt', 'sharp', 'dotenv']) {
  if (!fs.existsSync(path.join(BACKEND_OUT, 'node_modules', ...mod.split('/')))) {
    fail(`backend dependency missing: ${mod}`)
  }
}

console.log('\nPREPARE OK — app-resources ready.')
