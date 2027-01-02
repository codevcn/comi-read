#!/usr/bin/env node
'use strict';

/**
 * Comi Read read-only documentation drift checker.
 * Zero external dependencies. Never reads secrets (.env, .jwt-secret, *.pem, *.db).
 *
 * Usage:
 *   node scripts/check-doc-drift.js           # Exit 1 on [FAIL], exit 0 on [WARN]
 *   node scripts/check-doc-drift.js --strict  # Exit 1 on [FAIL] or [WARN]
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const STRICT = process.argv.includes('--strict');

const results = [];

function add(level, area, message) {
  results.push({ level, area, message });
}
const ok = (area, message) => add('OK', area, message);
const warn = (area, message) => add('WARN', area, message);
const fail = (area, message) => add('FAIL', area, message);

function exists(relPath) {
  return fs.existsSync(path.join(ROOT, relPath));
}

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function walkFiles(relDir, predicate, out = []) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) return out;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (['node_modules', '.git', 'dist', '.angular', 'build', 'upstream'].includes(entry.name)) continue;
      walkFiles(path.posix.join(relDir, entry.name), predicate, out);
    } else if (entry.isFile()) {
      const relFile = path.posix.join(relDir, entry.name);
      if (predicate(relFile, entry.name)) out.push(relFile);
    }
  }
  return out;
}

function expectMatch(relPath, regex, expected, label) {
  if (!exists(relPath)) {
    fail(label, `Missing file: ${relPath}`);
    return;
  }
  const text = readText(relPath);
  const matches = [...text.matchAll(new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`))];
  if (matches.length === 0) {
    warn(label, `${relPath}: pattern not found (${regex.source})`);
    return;
  }
  const mismatched = matches.map((m) => m[1]).filter((val) => val !== expected);
  if (mismatched.length > 0) {
    fail(label, `${relPath}: found [${[...new Set(mismatched)].join(', ')}], expected "${expected}"`);
  } else {
    ok(label, `${relPath}: ${expected} (${matches.length} ref${matches.length > 1 ? 's' : ''})`);
  }
}

function checkDesktopClientVersion() {
  const cmakePath = 'client-desktop/CMakeLists.txt';
  if (!exists(cmakePath)) {
    fail('desktop-version', `Missing SSOT file: ${cmakePath}`);
    return;
  }
  const cmakeMatch = readText(cmakePath).match(/project\(\s*comi_read_client\s+VERSION\s+(\d+\.\d+\.\d+)/);
  if (!cmakeMatch) {
    fail('desktop-version', `Cannot parse VERSION from ${cmakePath}`);
    return;
  }
  const ver = cmakeMatch[1];
  ok('desktop-version', `SSOT ${cmakePath}: ${ver}`);

  expectMatch('scripts/installer/comi-read.iss', /#define\s+AppVersion\s+"(\d+\.\d+\.\d+)"/, ver, 'desktop-version');
  expectMatch('UI/Web/src/app/landing/landing-page.component.ts', /DESKTOP_CLIENT_VERSION\s*=\s*'v(\d+\.\d+\.\d+)'/, ver, 'desktop-version');
  expectMatch('client-desktop/README.md', />\s*\*\*Version:\*\*\s*`(\d+\.\d+\.\d+)`/, ver, 'desktop-version');
  expectMatch('client-desktop/README.md', /comiread-cli\s+(\d+\.\d+\.\d+)/, ver, 'desktop-version');
  expectMatch('client-desktop/README.md', /ComiRead-Setup-(\d+\.\d+\.\d+)\.exe/, ver, 'desktop-version');
  expectMatch('README.md', /unified SemVer:\s*(\d+\.\d+\.\d+)/, ver, 'desktop-version');
  expectMatch('README.md', /ComiRead-Setup-(\d+\.\d+\.\d+)\.exe/, ver, 'desktop-version');
  expectMatch('PROJECT_CONTEXT.md', /unified\s+`(\d+\.\d+\.\d+)`/, ver, 'desktop-version');
  expectMatch('PROJECT_CONTEXT.md', /ComiRead-Setup-(\d+\.\d+\.\d+)\.exe/, ver, 'desktop-version');
  expectMatch('docs/features/ingest-and-desktop-client.md', /unified SemVer\s+`(\d+\.\d+\.\d+)`/, ver, 'desktop-version');
  expectMatch('docs/features/ingest-and-desktop-client.md', /ComiRead-Setup-(\d+\.\d+\.\d+)\.exe/, ver, 'desktop-version');
  expectMatch('docs/guides/local-development.md', /unified SemVer\s+\(`(\d+\.\d+\.\d+)`\)/, ver, 'desktop-version');
  expectMatch('docs/guides/local-development.md', /ComiRead-Setup-(\d+\.\d+\.\d+)\.exe/, ver, 'desktop-version');
  expectMatch('docs/VISION.md', /ComiRead-Setup-(\d+\.\d+\.\d+)\.exe/, ver, 'desktop-version');
}

function checkBackendVersion() {
  const pkgPath = 'server-nest/package.json';
  const cfgPath = 'server-nest/src/config/app-config.ts';
  if (!exists(pkgPath) || !exists(cfgPath)) {
    fail('backend-version', 'Missing server-nest/package.json or app-config.ts');
    return;
  }
  const pkgVersion = JSON.parse(readText(pkgPath)).version;
  const normalized = String(pkgVersion).replace(/-/g, '.');
  const cfgMatch = readText(cfgPath).match(/DEFAULT_VERSION\s*=\s*'([^']+)'/);
  if (!cfgMatch) {
    fail('backend-version', `Cannot parse DEFAULT_VERSION from ${cfgPath}`);
    return;
  }
  if (cfgMatch[1] !== normalized) {
    fail('backend-version', `${cfgPath}: "${cfgMatch[1]}" != normalized package.json "${normalized}"`);
  } else {
    ok('backend-version', `${pkgPath} (${pkgVersion}) matches ${cfgPath} (${cfgMatch[1]})`);
  }
  expectMatch('PROJECT_CONTEXT.md', /Backend \(`server-nest\/`\):\*\*\s*`([^`]+)`/, pkgVersion, 'backend-version');
  expectMatch('PROJECT_CONTEXT.md', /APP_CONFIG\.version\s*=\s*'([^']+)'/, cfgMatch[1], 'backend-version');
}

function checkStructuralCounts() {
  const contextText = readText('PROJECT_CONTEXT.md');

  // Controllers
  const serverFiles = walkFiles('server-nest/src', (rel) => rel.endsWith('.ts'));
  let controllerCount = 0;
  for (const rel of serverFiles) {
    const matches = readText(rel).match(/@Controller\(/g);
    if (matches) controllerCount += matches.length;
  }
  expectMatch('PROJECT_CONTEXT.md', /`(\d+)`\s+controllers\s+across/, String(controllerCount), 'counts');

  // Entities
  const entityFiles = walkFiles('server-nest/src/infrastructure/database/entities', (rel) => rel.endsWith('.entities.ts'));
  let entityCount = 0;
  for (const rel of entityFiles) {
    const matches = readText(rel).match(/@Entity\(/g);
    if (matches) entityCount += matches.length;
  }
  expectMatch('PROJECT_CONTEXT.md', /`(\d+)`\s+TypeORM Entities/, String(entityCount), 'counts');
  expectMatch('PROJECT_CONTEXT.md', /ALL_ENTITIES`\s*=\s*\*\*(\d+)\s+entities\*\*/, String(entityCount), 'counts');

  // Migrations (disk vs database.module.ts vs data-source.ts vs docs)
  const migrations = walkFiles('server-nest/src/infrastructure/database/migrations', (rel) => rel.endsWith('.ts'))
    .map((rel) => path.posix.basename(rel, '.ts'))
    .sort();
  const dbModuleText = readText('server-nest/src/infrastructure/database/database.module.ts');
  const dataSourceText = readText('server-nest/src/infrastructure/database/data-source.ts');
  const archText = readText('docs/specs/architecture.md');

  let migrationErrors = 0;
  for (const mig of migrations) {
    if (!dbModuleText.includes(mig)) {
      fail('migrations', `${mig} missing from database.module.ts`);
      migrationErrors++;
    }
    if (!dataSourceText.includes(mig)) {
      fail('migrations', `${mig} missing from data-source.ts`);
      migrationErrors++;
    }
    if (!archText.includes(mig)) {
      fail('migrations', `${mig} missing from docs/specs/architecture.md`);
      migrationErrors++;
    }
    if (!contextText.includes(mig)) {
      fail('migrations', `${mig} missing from PROJECT_CONTEXT.md`);
      migrationErrors++;
    }
  }
  if (migrationErrors === 0) {
    ok('migrations', `All ${migrations.length} migrations registered in DB module, data-source, architecture.md, and PROJECT_CONTEXT.md`);
  }
  expectMatch('PROJECT_CONTEXT.md', /migrations\/`?\s*\((\d+)\)/, String(migrations.length), 'counts');
  expectMatch('PROJECT_CONTEXT.md', /All\s+(\d+)\s+migrations\s+are\s+registered/, String(migrations.length), 'counts');

  // Locales
  const locales = walkFiles('UI/Web/src/assets/langs', (rel) => rel.endsWith('.json'));
  expectMatch('PROJECT_CONTEXT.md', /`(\d+)`\s+locales/, String(locales.length), 'counts');
  expectMatch('PROJECT_CONTEXT.md', /`(\d+)`\s+languages/, String(locales.length), 'counts');

  // Jest spec files & E2E list
  const specFiles = walkFiles('server-nest/test', (rel) => rel.endsWith('.spec.ts')).sort();
  const e2eFiles = specFiles
    .filter((rel) => rel.startsWith('server-nest/test/e2e/'))
    .map((rel) => path.posix.basename(rel));
  const localDevText = readText('docs/guides/local-development.md');

  let missingE2e = 0;
  for (const e2e of e2eFiles) {
    if (!localDevText.includes(e2e)) {
      fail('tests', `${e2e} missing from docs/guides/local-development.md`);
      missingE2e++;
    }
  }
  if (missingE2e === 0) {
    ok('tests', `All ${e2eFiles.length} e2e spec files listed in docs/guides/local-development.md`);
  }
  expectMatch('PROJECT_CONTEXT.md', /`(\d+)`\s+Jest spec files/, String(specFiles.length), 'counts');
}

function checkAdrs() {
  const adrFiles = walkFiles('docs/decisions', (_rel, name) => /^\d{4}-.+\.md$/.test(name))
    .map((rel) => path.posix.basename(rel))
    .sort();
  const adrReadme = readText('docs/decisions/README.md');
  let missing = 0;
  for (const adr of adrFiles) {
    if (!adrReadme.includes(adr)) {
      fail('adrs', `${adr} missing from docs/decisions/README.md`);
      missing++;
    }
  }
  if (missing === 0) {
    ok('adrs', `All ${adrFiles.length} ADR files indexed in docs/decisions/README.md`);
  }
  if (adrFiles.length > 0) {
    const highest = adrFiles[adrFiles.length - 1].slice(0, 4);
    expectMatch('PROJECT_CONTEXT.md', /ADRs\s*\(0001-(\d{4})\)/, highest, 'adrs');
  }
}

function stripCode(markdown) {
  // Remove fenced code blocks and inline code spans to avoid false link matches
  return markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]*`/g, '');
}

function checkMarkdownLinks() {
  const docFiles = [
    'AGENTS.md',
    'README.md',
    'PROJECT_CONTEXT.md',
    'DESIGN.md',
    'CHANGELOG.md',
    'SECURITY.md',
    'PRIVACY.md',
    'client-desktop/README.md',
    'brand-kit/README.md',
    'docs/archive/README.md',
    ...walkFiles('docs', (rel) => rel.endsWith('.md') && !rel.startsWith('docs/archive/')),
  ].filter((rel, idx, arr) => arr.indexOf(rel) === idx && exists(rel));

  const linkRegex = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let broken = 0;
  let checked = 0;

  for (const rel of docFiles) {
    const cleaned = stripCode(readText(rel));
    const baseDir = path.dirname(path.join(ROOT, rel));
    for (const match of cleaned.matchAll(linkRegex)) {
      const rawTarget = match[1];
      if (
        rawTarget.startsWith('http://') ||
        rawTarget.startsWith('https://') ||
        rawTarget.startsWith('mailto:') ||
        rawTarget.startsWith('file://') ||
        rawTarget.startsWith('#') ||
        rawTarget.includes('<') ||
        rawTarget.includes('>')
      ) {
        continue;
      }
      const withoutHashOrQuery = rawTarget.split('#')[0].split('?')[0];
      if (!withoutHashOrQuery) continue;
      checked++;
      const resolved = path.resolve(baseDir, withoutHashOrQuery);
      if (!fs.existsSync(resolved)) {
        fail('links', `${rel} -> broken relative link "${rawTarget}"`);
        broken++;
      }
    }
  }
  if (broken === 0) {
    ok('links', `Checked ${checked} relative links across ${docFiles.length} living docs (0 broken)`);
  }
}

function checkLandingRoutePolicies() {
  const ctrlPath = 'server-nest/src/modules/admin/landing-carousel.controller.ts';
  if (!exists(ctrlPath)) {
    fail('landing-policy', `Missing controller file: ${ctrlPath}`);
    return;
  }
  const src = readText(ctrlPath);
  const securityText = readText('SECURITY.md');
  const privacyText = readText('PRIVACY.md');
  const routes = [...new Set([...src.matchAll(/@Controller\('(api\/(?:admin|public)\/landing-[^']+)'\)/g)].map((m) => m[1]))].sort();

  let missing = 0;
  for (const route of routes) {
    if (!securityText.includes(route)) {
      fail('landing-policy', `${route} missing from SECURITY.md`);
      missing++;
    }
    if (route.startsWith('api/public/') && !privacyText.includes(route)) {
      fail('landing-policy', `${route} missing from PRIVACY.md`);
      missing++;
    }
  }
  if (missing === 0) {
    ok('landing-policy', `All ${routes.length} landing routes documented in SECURITY.md (and public routes in PRIVACY.md)`);
  }
}

function checkFeatureSpecIndex() {
  const specs = walkFiles('docs/features', (rel) => rel.endsWith('.md'))
    .map((rel) => path.posix.basename(rel))
    .sort();
  const docsReadme = readText('docs/README.md');
  const contextText = readText('PROJECT_CONTEXT.md');
  let missing = 0;
  for (const spec of specs) {
    if (!docsReadme.includes(spec)) {
      fail('feature-index', `${spec} missing from docs/README.md`);
      missing++;
    }
    if (!contextText.includes(spec)) {
      fail('feature-index', `${spec} missing from PROJECT_CONTEXT.md`);
      missing++;
    }
  }
  if (missing === 0) {
    ok('feature-index', `All ${specs.length} feature specs indexed in docs/README.md and PROJECT_CONTEXT.md`);
  }
}

function checkChangelogHeadings() {
  const lines = readText('CHANGELOG.md').split(/\r?\n/);
  let currentSection = null;
  let seen = new Set();
  let dupes = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('## ')) {
      currentSection = line.trim();
      seen = new Set();
    } else if (line.startsWith('### ') && currentSection) {
      const heading = line.trim();
      if (seen.has(heading)) {
        fail('changelog', `Duplicate heading "${heading}" inside "${currentSection}" (line ${i + 1})`);
        dupes++;
      } else {
        seen.add(heading);
      }
    }
  }
  if (dupes === 0) {
    ok('changelog', 'No duplicate ### headings within CHANGELOG.md sections');
  }
}

function checkBrandKitReadme() {
  const jsonPath = 'brand-kit/brand-kit.json';
  const readmePath = 'brand-kit/README.md';
  if (!exists(jsonPath) || !exists(readmePath)) {
    warn('brand-kit', 'Missing brand-kit.json or brand-kit/README.md');
    return;
  }
  const artifactCount = JSON.parse(readText(jsonPath)).artifacts.length;
  const readmeText = readText(readmePath);
  if (readmeText.includes('21 Brand Kit files')) {
    fail('brand-kit', `${readmePath} still contains stale "21 Brand Kit files" claim`);
    return;
  }
  expectMatch(readmePath, /`(\d+)`\s+artifact\s+entries/, String(artifactCount), 'brand-kit');
}

function checkProjectContextCommitSnapshot() {
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const match = readText('PROJECT_CONTEXT.md').match(/\*\*Commit:\*\*\s*`([0-9a-f]{40})`/i);
    if (!match) {
      warn('snapshot', 'Could not locate 40-char commit hash in PROJECT_CONTEXT.md');
    } else if (match[1].toLowerCase() !== head.toLowerCase()) {
      warn('snapshot', `PROJECT_CONTEXT.md commit ${match[1].slice(0, 8)} != git HEAD ${head.slice(0, 8)} (refresh baseline when auditing)`);
    } else {
      ok('snapshot', `PROJECT_CONTEXT.md commit matches HEAD (${head.slice(0, 8)})`);
    }
  } catch {
    warn('snapshot', 'git unavailable; skipped HEAD comparison');
  }
}

checkDesktopClientVersion();
checkBackendVersion();
checkStructuralCounts();
checkAdrs();
checkLandingRoutePolicies();
checkFeatureSpecIndex();
checkChangelogHeadings();
checkBrandKitReadme();
checkMarkdownLinks();
checkProjectContextCommitSnapshot();

const counts = { OK: 0, WARN: 0, FAIL: 0 };
for (const r of results) {
  counts[r.level]++;
  const tag = r.level === 'OK' ? '[OK]  ' : r.level === 'WARN' ? '[WARN]' : '[FAIL]';
  console.log(`${tag} [${r.area}] ${r.message}`);
}

console.log(`\nSummary: ${counts.OK} ok, ${counts.WARN} warn, ${counts.FAIL} fail`);
if (counts.FAIL > 0 || (STRICT && counts.WARN > 0)) {
  process.exit(1);
}
