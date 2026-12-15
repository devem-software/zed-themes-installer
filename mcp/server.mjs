import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";

const BASE_URL = "https://zed-themes.com";
const CATALOG_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 horas

function getZedConfigDir() {
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "Zed");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Zed");
  }
  const configHome =
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(configHome, "zed");
}

function getZedThemesDir() {
  return path.join(getZedConfigDir(), "themes");
}

function getZedSettingsPath() {
  return path.join(getZedConfigDir(), "settings.json");
}

function getCatalogCachePath() {
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "zed-themes-installer", "catalog.json");
  }
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Caches",
      "zed-themes-installer",
      "catalog.json"
    );
  }
  const cacheHome =
    process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(cacheHome, "zed-themes-installer", "catalog.json");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function httpGet(url) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Zed-Themes-Installer/0.6.0",
      Accept: "text/html,application/json,application/xml;q=0.9,*/*;q=0.8",
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} al consultar ${url}`);
  }
  return await res.text();
}

function extractMetadataFromHtml(html, nameMap) {
  const unescaped = html.replace(/\\"/g, '"');

  const idFirstRegex =
    /"id"\s*:\s*"([a-zA-Z0-9_-]{8,})"\s*,\s*"name"\s*:\s*"([^"\\]+)"/g;
  for (const m of unescaped.matchAll(idFirstRegex)) {
    if (!nameMap.has(m[1])) nameMap.set(m[1], m[2]);
  }

  const nameFirstRegex =
    /"name"\s*:\s*"([^"\\]+)"\s*,\s*"id"\s*:\s*"([a-zA-Z0-9_-]{8,})"/g;
  for (const m of unescaped.matchAll(nameFirstRegex)) {
    if (!nameMap.has(m[2])) nameMap.set(m[2], m[1]);
  }

  const linkRegex =
    /<a[^>]*href=["']\/themes\/([a-zA-Z0-9_-]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of html.matchAll(linkRegex)) {
    const slug = m[1];
    const cleanText = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (slug && cleanText && !nameMap.has(slug)) {
      nameMap.set(slug, cleanText);
    }
  }
}

function readCatalogCache() {
  try {
    const cachePath = getCatalogCachePath();
    if (!fs.existsSync(cachePath)) return null;
    const raw = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (
      typeof raw?.timestamp === "number" &&
      Date.now() - raw.timestamp < CATALOG_CACHE_TTL_MS &&
      Array.isArray(raw?.items) &&
      raw.items.length > 0
    ) {
      return raw.items;
    }
  } catch {}
  return null;
}

function writeCatalogCache(items) {
  try {
    const cachePath = getCatalogCachePath();
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(
      cachePath,
      JSON.stringify({ timestamp: Date.now(), items }, null, 2),
      "utf8"
    );
  } catch {}
}

function updateCachedThemeName(slug, name) {
  if (!name || name === slug) return;
  try {
    const cachePath = getCatalogCachePath();
    if (!fs.existsSync(cachePath)) return;
    const raw = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (!Array.isArray(raw?.items)) return;
    let changed = false;
    for (const item of raw.items) {
      if (item.slug === slug && !item.name) {
        item.name = name;
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(cachePath, JSON.stringify(raw, null, 2), "utf8");
    }
  } catch {}
}

async function fetchThemeCatalog(forceRefresh = false) {
  if (!forceRefresh) {
    const cached = readCatalogCache();
    if (cached) return cached;
  }

  const sources = await Promise.allSettled([
    httpGet(BASE_URL),
    httpGet(`${BASE_URL}/sitemap.xml`),
  ]);

  const slugs = new Set();
  const nameMap = new Map();
  const slugRegex = /\/themes\/([a-zA-Z0-9_-]+)/g;

  sources.forEach((result, index) => {
    if (result.status !== "fulfilled") return;
    const content = result.value;
    if (index === 0) {
      extractMetadataFromHtml(content, nameMap);
    }
    for (const match of content.matchAll(slugRegex)) {
      const slug = match[1];
      if (slug && slug !== "new" && slug !== "submit") {
        slugs.add(slug);
      }
    }
  });

  if (slugs.size === 0) {
    throw new Error(
      "No se encontraron temas en zed-themes.com. Verifica tu conexión a internet."
    );
  }

  const items = Array.from(slugs)
    .map((slug) => ({
      slug,
      name: nameMap.get(slug) || "",
    }))
    .sort((a, b) => {
      const labelA = a.name || a.slug;
      const labelB = b.name || b.slug;
      return labelA.localeCompare(labelB);
    });

  writeCatalogCache(items);
  return items;
}

function hasValidThemeStyles(parsed) {
  if (!Array.isArray(parsed?.themes) || parsed.themes.length === 0) return false;
  const first = parsed.themes[0];
  return (
    first &&
    typeof first.style === "object" &&
    first.style !== null &&
    Object.keys(first.style).length > 0
  );
}

function findJsonWithThemes(text) {
  let searchFrom = 0;

  while (searchFrom < text.length) {
    const keyIdx = text.indexOf('"themes"', searchFrom);
    if (keyIdx === -1) break;
    searchFrom = keyIdx + 8;

    const bracePositions = [];
    for (let i = keyIdx - 1; i >= 0 && bracePositions.length < 6; i--) {
      if (text[i] === "{") bracePositions.push(i);
    }

    for (const start of bracePositions) {
      let depth = 0;
      let inString = false;
      let escape = false;

      for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
          if (escape) escape = false;
          else if (ch === "\\") escape = true;
          else if (ch === '"') inString = false;
          continue;
        }

        if (ch === '"') inString = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            const candidate = text.slice(start, i + 1);
            try {
              const parsed = JSON.parse(candidate);
              if (hasValidThemeStyles(parsed)) {
                return parsed;
              }
            } catch {}
            break;
          }
        }
      }
    }
  }

  return null;
}

function normalizeThemeSchema(rawThemeObj, fallbackSlug) {
  const firstVariantName = rawThemeObj.themes?.[0]?.name || fallbackSlug;
  return {
    $schema:
      typeof rawThemeObj.$schema === "string"
        ? rawThemeObj.$schema
        : "https://zed.dev/schema/themes/v0.2.0.json",
    name:
      typeof rawThemeObj.name === "string" && rawThemeObj.name.trim()
        ? rawThemeObj.name.trim()
        : firstVariantName,
    author:
      typeof rawThemeObj.author === "string" && rawThemeObj.author.trim()
        ? rawThemeObj.author.trim()
        : "zed-themes.com",
    themes: rawThemeObj.themes.map((variant, index) => ({
      ...variant,
      name:
        typeof variant.name === "string" && variant.name.trim()
          ? variant.name.trim()
          : index === 0
            ? firstVariantName
            : `${firstVariantName} ${index + 1}`,
      appearance: variant.appearance === "light" ? "light" : "dark",
    })),
  };
}

async function fetchThemeJson(slug) {
  const safeSlug = slug.trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeSlug) {
    throw new Error("El slug del tema no es válido.");
  }

  const directUrls = [
    `${BASE_URL}/api/themes/${safeSlug}/download`,
    `${BASE_URL}/api/themes/${safeSlug}`,
    `${BASE_URL}/themes/${safeSlug}.json`,
  ];

  for (const url of directUrls) {
    try {
      const body = await httpGet(url);
      const parsed = JSON.parse(body);
      if (hasValidThemeStyles(parsed)) {
        const normalized = normalizeThemeSchema(parsed, safeSlug);
        updateCachedThemeName(safeSlug, normalized.themes[0]?.name);
        return { slug: safeSlug, data: normalized };
      }
    } catch {}
  }

  const pageUrl = `${BASE_URL}/themes/${safeSlug}`;
  const html = await httpGet(pageUrl);

  const extracted =
    findJsonWithThemes(html) ||
    findJsonWithThemes(html.replace(/\\"/g, '"').replace(/\\\\/g, "\\"));

  if (!extracted) {
    throw new Error(
      `No se pudo extraer el JSON del tema '${safeSlug}' desde ${pageUrl}.`
    );
  }

  const normalized = normalizeThemeSchema(extracted, safeSlug);
  updateCachedThemeName(safeSlug, normalized.themes[0]?.name);
  return { slug: safeSlug, data: normalized };
}

function getInstalledThemesMap() {
  const themesDir = getZedThemesDir();
  const installed = new Map();
  if (!fs.existsSync(themesDir)) return installed;

  try {
    for (const file of fs.readdirSync(themesDir)) {
      if (
        !file.endsWith(".json") ||
        file.startsWith("zed-themes-preview") ||
        file.startsWith(".zed-themes-preview")
      ) {
        continue;
      }
      const slug = file.slice(0, -5);
      const filePath = path.join(themesDir, file);
      let variants = [];
      let familyName = slug;
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (typeof parsed?.name === "string" && parsed.name.trim()) {
          familyName = parsed.name.trim();
        }
        if (Array.isArray(parsed?.themes)) {
          variants = parsed.themes.map((t) => ({
            name: t.name || familyName,
            appearance: t.appearance === "light" ? "light" : "dark",
          }));
        }
      } catch {}
      installed.set(slug, { slug, filePath, familyName, variants });
    }
  } catch {}

  return installed;
}

function findThemeObjectRange(rawContent) {
  const keyMatch = /^[ \t]*"theme"\s*:\s*\{/m.exec(rawContent);
  if (!keyMatch) return null;

  const openBraceIdx = rawContent.indexOf("{", keyMatch.index);
  if (openBraceIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = openBraceIdx; i < rawContent.length; i++) {
    const ch = rawContent[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return {
          start: keyMatch.index,
          openBrace: openBraceIdx,
          end: i + 1,
          body: rawContent.slice(openBraceIdx, i + 1),
        };
      }
    }
  }
  return null;
}

function patchThemeInJsonc(rawContent, newThemeName, appearance = "dark") {
  const escaped = JSON.stringify(newThemeName);
  const slotKey = appearance === "light" ? "light" : "dark";

  if (!rawContent || !rawContent.trim()) {
    return `{\n  "theme": ${escaped}\n}\n`;
  }

  // Preserva la configuración de objeto { "mode": "system" | "dark" | "light", "light": ..., "dark": ... }
  const objRange = findThemeObjectRange(rawContent);
  if (objRange) {
    let block = objRange.body;
    const isSystemMode = /"mode"\s*:\s*"system"/.test(block);

    if (!isSystemMode && /"mode"\s*:\s*"(?:light|dark)"/.test(block)) {
      block = block.replace(/"mode"\s*:\s*"(?:light|dark)"/, `"mode": "${slotKey}"`);
    }

    const slotRegex = new RegExp(`("${slotKey}"\\s*:\\s*)"(?:\\\\.|[^"\\\\])*"`);
    if (slotRegex.test(block)) {
      block = block.replace(slotRegex, `$1${escaped}`);
    } else {
      block = block.replace(/\{/, `{\n    "${slotKey}": ${escaped},`);
    }

    return (
      rawContent.slice(0, objRange.openBrace) +
      block +
      rawContent.slice(objRange.end)
    );
  }

  // Si "theme" es un string directo
  if (/^[ \t]*"theme"\s*:\s*"(?:\\.|[^"\\])*"/m.test(rawContent)) {
    return rawContent.replace(
      /^[ \t]*"theme"\s*:\s*"(?:\\.|[^"\\])*"/m,
      `  "theme": ${escaped}`
    );
  }

  return rawContent.replace(/^\s*\{/, `{\n  "theme": ${escaped},`);
}

async function applyThemeToZedSettings(
  baseSettingsRaw,
  themeName,
  appearance = "dark",
  waitMs = 750
) {
  const settingsPath = getZedSettingsPath();
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });

  const currentRaw =
    baseSettingsRaw !== null
      ? baseSettingsRaw
      : fs.existsSync(settingsPath)
        ? fs.readFileSync(settingsPath, "utf8")
        : "";

  const updated = patchThemeInJsonc(currentRaw, themeName, appearance);

  if (waitMs > 0) {
    await sleep(waitMs);
  }
  fs.writeFileSync(settingsPath, updated, "utf8");

  await sleep(150);
  const now = new Date();
  try {
    fs.utimesSync(settingsPath, now, now);
  } catch {}
}

function selectVariant(themeObj, variantSelector) {
  const list = themeObj.themes || [];
  if (list.length === 0) return { variant: null, index: 0 };

  if (typeof variantSelector === "number" && Number.isFinite(variantSelector)) {
    const idx = Math.max(0, Math.min(list.length - 1, Math.trunc(variantSelector)));
    return { variant: list[idx], index: idx };
  }

  if (typeof variantSelector === "string" && variantSelector.trim()) {
    const needle = variantSelector.trim().toLowerCase();
    const foundIdx = list.findIndex(
      (v) =>
        v.name?.toLowerCase() === needle ||
        v.name?.toLowerCase().includes(needle) ||
        v.appearance?.toLowerCase() === needle
    );
    if (foundIdx !== -1) {
      return { variant: list[foundIdx], index: foundIdx };
    }
  }

  return { variant: list[0], index: 0 };
}

async function installThemeToDisk(
  slugInput,
  activateInSettings = true,
  variantSelector = 0
) {
  const { slug, data } = await fetchThemeJson(slugInput);
  const themesDir = getZedThemesDir();
  fs.mkdirSync(themesDir, { recursive: true });

  const targetFile = path.join(themesDir, `${slug}.json`);
  fs.writeFileSync(targetFile, JSON.stringify(data, null, 2), "utf8");

  const { variant } = selectVariant(data, variantSelector);
  const chosenName = variant?.name || slug;
  const chosenAppearance = variant?.appearance || "dark";
  const themeNames = data.themes
    .map((t) => `${t.name} [${t.appearance}]`)
    .join(", ");

  if (activateInSettings) {
    await applyThemeToZedSettings(null, chosenName, chosenAppearance, 750);
  }

  return (
    `Tema '${chosenName}' (${slug}) instalado y activado.\n` +
    `- Variantes incluidas: ${themeNames}\n` +
    `- Archivo guardado en: ${targetFile}\n` +
    `- Para cambiar entre variantes en Zed: Ctrl+Shift+P -> "theme selector: toggle"`
  );
}

function uninstallThemeFromDisk(slugInput) {
  const safeSlug = slugInput.trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeSlug) {
    throw new Error("El slug del tema no es válido.");
  }

  const installedMap = getInstalledThemesMap();
  const entry = installedMap.get(safeSlug);
  if (!entry) {
    throw new Error(`El tema '${safeSlug}' no está instalado localmente.`);
  }

  fs.unlinkSync(entry.filePath);

  const settingsPath = getZedSettingsPath();
  let revertedSettings = false;
  if (fs.existsSync(settingsPath)) {
    let raw = fs.readFileSync(settingsPath, "utf8");
    for (const v of entry.variants) {
      const escapedOld = JSON.stringify(v.name);
      if (raw.includes(escapedOld)) {
        const fallback = v.appearance === "light" ? "One Light" : "One Dark";
        raw = raw.replaceAll(escapedOld, JSON.stringify(fallback));
        revertedSettings = true;
      }
    }
    if (revertedSettings) {
      fs.writeFileSync(settingsPath, raw, "utf8");
    }
  }

  return (
    `Tema '${entry.familyName}' (${safeSlug}) eliminado de ${entry.filePath}.` +
    (revertedSettings
      ? "\n- Se restableció el tema por defecto en settings.json."
      : "")
  );
}

async function installRandomTheme() {
  const catalog = await fetchThemeCatalog(false);
  const installedMap = getInstalledThemesMap();
  const candidates = catalog.filter((item) => !installedMap.has(item.slug));
  const pool = candidates.length > 0 ? candidates : catalog;
  const picked = pool[Math.floor(Math.random() * pool.length)];
  return await installThemeToDisk(picked.slug, true, 0);
}

function hexToRgb(hex) {
  if (typeof hex !== "string") return null;
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6 && clean.length !== 8) return null;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return { r, g, b };
}

function buildPaletteSwatches(variant) {
  const st = variant?.style;
  if (!st || typeof st !== "object") return "";

  const rawColors = [
    st["background"] || st["editor.background"],
    st["surface.background"] || st["elevated_surface.background"],
    st["text"],
    st["text.accent"] || st["terminal.ansi.cyan"] || st["terminal.ansi.blue"],
    st?.syntax?.keyword?.color || st["terminal.ansi.magenta"],
    st?.syntax?.string?.color || st["terminal.ansi.green"],
  ];

  const blocks = [];
  const seen = new Set();
  for (const hex of rawColors) {
    const rgb = hexToRgb(hex);
    if (!rgb) continue;
    const key = `${rgb.r},${rgb.g},${rgb.b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    blocks.push(`\x1b[48;2;${rgb.r};${rgb.g};${rgb.b}m  \x1b[0m`);
    if (blocks.length >= 5) break;
  }

  return blocks.length > 0 ? ` ${blocks.join("")}` : "";
}

// --- MODO INTERACTIVO CON VISTA PREVIA EN VIVO (browse) ---
async function runInteractiveBrowser() {
  if (!process.stdin.isTTY) {
    console.error("El modo interactivo requiere ejecutarse dentro de una terminal.");
    process.exit(1);
  }

  process.stdout.write("Cargando catálogo desde zed-themes.com...\n");
  let catalog = await fetchThemeCatalog(false);
  const cache = new Map();
  const variantIndices = new Map();
  let installedMap = getInstalledThemesMap();

  const themesDir = getZedThemesDir();
  fs.mkdirSync(themesDir, { recursive: true });

  const settingsPath = getZedSettingsPath();
  let hadSettings = fs.existsSync(settingsPath);
  let originalSettingsRaw = hadSettings
    ? fs.readFileSync(settingsPath, "utf8")
    : null;

  let query = "";
  let onlyInstalled = false;
  let selectedIdx = 0;
  let scrollOffset = 0;
  let previewToken = 0;
  let downloadingSlug = null;
  let activePreviewSlug = null;
  let errorSlug = null;
  let currentPreviewFile = null;
  let cleanedUp = false;
  let isInstalling = false;

  const listStartRow = 4;

  function getFiltered() {
    const q = query.trim().toLowerCase();
    return catalog.filter((item) => {
      if (onlyInstalled && !installedMap.has(item.slug)) return false;
      if (!q) return true;
      return (
        item.slug.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q)
      );
    });
  }

  function cleanupPreviewFiles(restoreSettings) {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      for (const f of fs.readdirSync(themesDir)) {
        if (
          (f.startsWith("zed-themes-preview") ||
            f.startsWith(".zed-themes-preview")) &&
          f.endsWith(".json")
        ) {
          fs.unlinkSync(path.join(themesDir, f));
        }
      }
    } catch {}
    if (restoreSettings) {
      try {
        if (hadSettings && originalSettingsRaw !== null) {
          fs.writeFileSync(settingsPath, originalSettingsRaw, "utf8");
        } else if (!hadSettings && fs.existsSync(settingsPath)) {
          fs.unlinkSync(settingsPath);
        }
      } catch {}
    }
  }

  function exitBrowser(restoreSettings, finalMessage) {
    process.stdout.write("\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[2J\x1b[H");
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
    cleanupPreviewFiles(restoreSettings);
    if (finalMessage) console.log(finalMessage);
    process.exit(0);
  }

  process.on("SIGINT", () => exitBrowser(true, "Vista previa cancelada."));
  process.on("SIGTERM", () => exitBrowser(true, "Vista previa cancelada."));

  function getStatusDots(slug) {
    const slot1 =
      errorSlug === slug ? "🟥" : installedMap.has(slug) ? "🟦" : "⬛";
    const slot2 = downloadingSlug === slug ? "🟨" : "⬛";
    const slot3 = activePreviewSlug === slug ? "🟩" : "⬛";
    return `${slot1}${slot2}${slot3}`;
  }

  function render() {
    const filtered = getFiltered();
    const rows = Math.max(8, (process.stdout.rows || 24) - 4);

    if (selectedIdx >= filtered.length) {
      selectedIdx = Math.max(0, filtered.length - 1);
    }
    if (selectedIdx < scrollOffset) scrollOffset = selectedIdx;
    if (selectedIdx >= scrollOffset + rows) {
      scrollOffset = selectedIdx - rows + 1;
    }

    const currentItem = filtered[selectedIdx];
    const currentThemeObj = currentItem ? cache.get(currentItem.slug) : null;
    const currentVarIdx = currentItem
      ? variantIndices.get(currentItem.slug) || 0
      : 0;
    const currentVariant = currentThemeObj?.themes?.[currentVarIdx] || null;

    const swatches = buildPaletteSwatches(currentVariant);
    const variantBadge =
      currentThemeObj && currentThemeObj.themes.length > 1
        ? ` \x1b[36m[${currentVarIdx + 1}/${currentThemeObj.themes.length}: ${currentVariant?.name} (${currentVariant?.appearance})]\x1b[0m`
        : "";
    const filterBadge = onlyInstalled
      ? " \x1b[1;34m[Solo instalados]\x1b[0m"
      : "";

    const lineWidth = Math.min(104, process.stdout.columns || 80);
    let out = "\x1b[H\x1b[2J";
    out += `\x1b[1;36m ZED THEMES (${filtered.length}/${catalog.length})\x1b[0m${swatches}${variantBadge}${filterBadge}\n`;
    out += ` Buscar: \x1b[1;33m${query}\x1b[0m█  \x1b[2m[↑↓/Clic: Prev | ←→/Tab: Var | Enter: Inst | Supr: Quit | Ctrl+L: Loc | Ctrl+R: Act | Esc: Salir]\x1b[0m\n`;
    out += `\x1b[2m${"─".repeat(lineWidth)}\x1b[0m\n`;

    if (filtered.length === 0) {
      out += "  (Sin coincidencias)\n";
    } else {
      const slice = filtered.slice(scrollOffset, scrollOffset + rows);
      slice.forEach((item, idx) => {
        const realIdx = scrollOffset + idx;
        const isSelected = realIdx === selectedIdx;
        const label = item.name || item.slug;
        const dots = getStatusDots(item.slug);

        if (isSelected) {
          out += `\x1b[7m ${dots} ${label} \x1b[0m\n`;
        } else {
          out += ` ${dots} ${label}\n`;
        }
      });
    }

    process.stdout.write(out);
  }

  async function triggerLivePreview() {
    if (isInstalling) return;
    const filtered = getFiltered();
    const item = filtered[selectedIdx];
    if (!item) return;

    const currentToken = ++previewToken;
    downloadingSlug = item.slug;
    errorSlug = null;
    render();

    try {
      let themeObj = cache.get(item.slug);
      if (!themeObj) {
        const fetched = await fetchThemeJson(item.slug);
        themeObj = fetched.data;
        cache.set(item.slug, themeObj);
      }

      if (currentToken !== previewToken || isInstalling) return;

      const vIdx = variantIndices.get(item.slug) || 0;
      const chosenVariant = themeObj.themes[vIdx] || themeObj.themes[0];
      const baseName = chosenVariant?.name || item.slug;

      if (!item.name && themeObj.themes[0]?.name) {
        item.name = themeObj.themes[0].name;
      }

      const previewName = `${baseName} [Preview]`;
      const previewPayload = {
        ...themeObj,
        name: previewName,
        themes: themeObj.themes.map((t, i) =>
          i === vIdx ? { ...t, name: previewName } : t
        ),
      };

      const nextPreviewFile = path.join(
        themesDir,
        `zed-themes-preview-${Date.now()}.json`
      );
      fs.writeFileSync(
        nextPreviewFile,
        JSON.stringify(previewPayload, null, 2),
        "utf8"
      );
      if (currentPreviewFile && fs.existsSync(currentPreviewFile)) {
        try {
          fs.unlinkSync(currentPreviewFile);
        } catch {}
      }
      currentPreviewFile = nextPreviewFile;

      await applyThemeToZedSettings(
        originalSettingsRaw,
        previewName,
        chosenVariant?.appearance || "dark",
        750
      );
      if (currentToken !== previewToken || isInstalling) return;

      downloadingSlug = null;
      activePreviewSlug = item.slug;
      render();
    } catch {
      if (currentToken !== previewToken || isInstalling) return;
      downloadingSlug = null;
      errorSlug = item.slug;
      render();
    }
  }

  async function confirmInstall() {
    if (isInstalling) return;
    const filtered = getFiltered();
    const item = filtered[selectedIdx];
    if (!item) return;

    isInstalling = true;
    previewToken++;
    downloadingSlug = item.slug;
    errorSlug = null;
    render();

    try {
      let themeObj = cache.get(item.slug);
      if (!themeObj) {
        const fetched = await fetchThemeJson(item.slug);
        themeObj = fetched.data;
      }

      const targetFile = path.join(themesDir, `${item.slug}.json`);
      fs.writeFileSync(targetFile, JSON.stringify(themeObj, null, 2), "utf8");

      const vIdx = variantIndices.get(item.slug) || 0;
      const chosenVariant = themeObj.themes[vIdx] || themeObj.themes[0];
      const primaryName = chosenVariant?.name || item.slug;
      const variants = themeObj.themes
        .map((t) => `${t.name} [${t.appearance}]`)
        .join(", ");

      await applyThemeToZedSettings(
        originalSettingsRaw,
        primaryName,
        chosenVariant?.appearance || "dark",
        750
      );

      exitBrowser(
        false,
        `Tema '${primaryName}' (${item.slug}.json) instalado y activado.\n` +
          `- Variantes en este archivo: ${variants}\n` +
          `- Para cambiar de variante en Zed: Ctrl+Shift+P -> "theme selector: toggle"`
      );
    } catch {
      isInstalling = false;
      downloadingSlug = null;
      errorSlug = item.slug;
      render();
    }
  }

  function removeSelectedTheme() {
    if (isInstalling) return;
    const filtered = getFiltered();
    const item = filtered[selectedIdx];
    if (!item || !installedMap.has(item.slug)) return;

    try {
      const entry = installedMap.get(item.slug);
      uninstallThemeFromDisk(item.slug);
      installedMap = getInstalledThemesMap();

      // Si el tema eliminado era el que estaba activo al abrir el explorador, actualiza el respaldo
      if (hadSettings && originalSettingsRaw !== null && entry) {
        for (const v of entry.variants) {
          const escapedOld = JSON.stringify(v.name);
          if (originalSettingsRaw.includes(escapedOld)) {
            const fallback = v.appearance === "light" ? "One Light" : "One Dark";
            originalSettingsRaw = originalSettingsRaw.replaceAll(
              escapedOld,
              JSON.stringify(fallback)
            );
          }
        }
      }
      render();
    } catch {
      errorSlug = item.slug;
      render();
    }
  }

  async function refreshCatalogNow() {
    if (isInstalling) return;
    const filtered = getFiltered();
    const currentItem = filtered[selectedIdx];
    if (currentItem) downloadingSlug = currentItem.slug;
    render();
    try {
      catalog = await fetchThemeCatalog(true);
      installedMap = getInstalledThemesMap();
      downloadingSlug = null;
      selectedIdx = 0;
      scrollOffset = 0;
      render();
      triggerLivePreview();
    } catch {
      downloadingSlug = null;
      render();
    }
  }

  function cycleVariant(delta) {
    const filtered = getFiltered();
    const item = filtered[selectedIdx];
    if (!item) return;
    const themeObj = cache.get(item.slug);
    if (!themeObj || !Array.isArray(themeObj.themes) || themeObj.themes.length <= 1) {
      return;
    }
    const len = themeObj.themes.length;
    const current = variantIndices.get(item.slug) || 0;
    const next = (current + delta + len) % len;
    variantIndices.set(item.slug, next);
    triggerLivePreview();
  }

  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  process.stdout.write("\x1b[?25l\x1b[?1000h\x1b[?1006h");

  render();
  triggerLivePreview();

  process.stdin.on("data", (chunk) => {
    // Esc o Ctrl+C
    if (chunk === "\x03" || chunk === "\x1b") {
      exitBrowser(true, "Vista previa cancelada. Tema original restaurado.");
      return;
    }

    // Enter -> Instalar y activar variante seleccionada
    if (chunk === "\r" || chunk === "\n") {
      confirmInstall();
      return;
    }

    // Ctrl+L -> Alternar filtro "Solo instalados"
    if (chunk === "\x0c") {
      onlyInstalled = !onlyInstalled;
      selectedIdx = 0;
      scrollOffset = 0;
      render();
      if (getFiltered().length > 0) triggerLivePreview();
      return;
    }

    // Ctrl+R -> Forzar recarga del catálogo desde zed-themes.com
    if (chunk === "\x12") {
      refreshCatalogNow();
      return;
    }

    // Delete (Supr) o Ctrl+D -> Desinstalar tema seleccionado
    if (chunk === "\x1b[3~" || chunk === "\x04") {
      removeSelectedTheme();
      return;
    }

    // Flecha izquierda -> Variante anterior
    if (chunk === "\x1b[D") {
      cycleVariant(-1);
      return;
    }

    // Flecha derecha o Tab -> Variante siguiente
    if (chunk === "\x1b[C" || chunk === "\x09") {
      cycleVariant(1);
      return;
    }

    // Flecha arriba
    if (chunk === "\x1b[A") {
      if (selectedIdx > 0) {
        selectedIdx--;
        triggerLivePreview();
      }
      return;
    }

    // Flecha abajo
    if (chunk === "\x1b[B") {
      const filtered = getFiltered();
      if (selectedIdx < filtered.length - 1) {
        selectedIdx++;
        triggerLivePreview();
      }
      return;
    }

    // Ratón SGR (\x1b[<btn;col;rowM)
    const sgrMatch = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(chunk);
    if (sgrMatch) {
      const btn = parseInt(sgrMatch[1], 10);
      const row = parseInt(sgrMatch[3], 10);
      const action = sgrMatch[4];
      if (btn === 0 && action === "M") {
        const clickedIdx = scrollOffset + (row - listStartRow);
        const filtered = getFiltered();
        if (clickedIdx >= 0 && clickedIdx < filtered.length) {
          selectedIdx = clickedIdx;
          triggerLivePreview();
        }
      } else if (btn === 64) {
        if (selectedIdx > 0) {
          selectedIdx--;
          triggerLivePreview();
        }
      } else if (btn === 65) {
        const filtered = getFiltered();
        if (selectedIdx < filtered.length - 1) {
          selectedIdx++;
          triggerLivePreview();
        }
      }
      return;
    }

    // Ratón X10 fallback (\x1b[M + btn + x + y)
    if (chunk.startsWith("\x1b[M") && chunk.length >= 6) {
      const btn = chunk.charCodeAt(3) - 32;
      const row = chunk.charCodeAt(5) - 32;
      if (btn === 0) {
        const clickedIdx = scrollOffset + (row - listStartRow);
        const filtered = getFiltered();
        if (clickedIdx >= 0 && clickedIdx < filtered.length) {
          selectedIdx = clickedIdx;
          triggerLivePreview();
        }
      } else if (btn === 64) {
        if (selectedIdx > 0) {
          selectedIdx--;
          triggerLivePreview();
        }
      } else if (btn === 65) {
        const filtered = getFiltered();
        if (selectedIdx < filtered.length - 1) {
          selectedIdx++;
          triggerLivePreview();
        }
      }
      return;
    }

    // Backspace
    if (chunk === "\x7f" || chunk === "\b") {
      if (query.length > 0) {
        query = query.slice(0, -1);
        selectedIdx = 0;
        scrollOffset = 0;
        render();
      }
      return;
    }

    // Texto imprimible para búsqueda
    if (chunk.length === 1 && chunk >= " " && chunk <= "~") {
      query += chunk;
      selectedIdx = 0;
      scrollOffset = 0;
      render();
    }
  });
}

// --- MODO CLI DIRECTO ---
const cliArgs = process.argv.slice(2);
if (cliArgs.length > 0) {
  const cmd = cliArgs[0].toLowerCase();
  try {
    if (cmd === "browse" || cmd === "explorar") {
      await runInteractiveBrowser();
    } else if (cmd === "list" || cmd === "listar") {
      const force = cliArgs.includes("--refresh") || cliArgs.includes("-r");
      const filterArg = cliArgs
        .slice(1)
        .find((a) => !a.startsWith("-"))
        ?.trim()
        .toLowerCase();

      const catalog = await fetchThemeCatalog(force);
      const installedMap = getInstalledThemesMap();
      const filtered = filterArg
        ? catalog.filter(
            (item) =>
              item.slug.toLowerCase().includes(filterArg) ||
              item.name.toLowerCase().includes(filterArg)
          )
        : catalog;

      console.log(`Temas en ${BASE_URL} (${filtered.length}):\n`);
      for (const item of filtered) {
        const mark = installedMap.has(item.slug) ? " [instalado]" : "";
        console.log(
          item.name
            ? `  - ${item.name} (${item.slug})${mark}`
            : `  - ${item.slug}${mark}`
        );
      }
      process.exit(0);
    } else if (cmd === "installed" || cmd === "instalados") {
      const installedMap = getInstalledThemesMap();
      if (installedMap.size === 0) {
        console.log("No hay temas instalados en ~/.config/zed/themes/.");
        process.exit(0);
      }
      console.log(`Temas instalados (${installedMap.size}):\n`);
      for (const entry of installedMap.values()) {
        const vars = entry.variants
          .map((v) => `${v.name} [${v.appearance}]`)
          .join(", ");
        console.log(`  - ${entry.familyName} (${entry.slug}): ${vars}`);
      }
      process.exit(0);
    } else if (cmd === "install" || cmd === "instalar") {
      const slug = cliArgs[1];
      const variant = cliArgs[2] || 0;
      if (!slug) {
        console.error(
          "Indica el slug del tema. Ej: node mcp/server.mjs install dracula [variante]"
        );
        process.exit(1);
      }
      const resultMsg = await installThemeToDisk(slug, true, variant);
      console.log(`\n${resultMsg}`);
      process.exit(0);
    } else if (
      cmd === "remove" ||
      cmd === "uninstall" ||
      cmd === "eliminar" ||
      cmd === "desinstalar"
    ) {
      const slug = cliArgs[1];
      if (!slug) {
        console.error(
          "Indica el slug del tema a eliminar. Ej: node mcp/server.mjs remove dracula"
        );
        process.exit(1);
      }
      const resultMsg = uninstallThemeFromDisk(slug);
      console.log(`\n${resultMsg}`);
      process.exit(0);
    } else if (cmd === "random" || cmd === "aleatorio") {
      const resultMsg = await installRandomTheme();
      console.log(`\n${resultMsg}`);
      process.exit(0);
    } else {
      console.error(
        "Uso: node mcp/server.mjs [browse | list [filtro] [--refresh] | installed | install <slug> [variante] | remove <slug> | random]"
      );
      process.exit(1);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

// --- MODO SERVIDOR MCP ---
function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const rl = readline.createInterface({
  input: process.stdin,
  terminal: false,
  crlfDelay: Infinity,
});

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (req.id === undefined || req.id === null) return;

  try {
    if (req.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: req.params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: {
            name: "zed-themes-installer",
            version: "0.6.0",
          },
        },
      });
      return;
    }

    if (req.method === "ping") {
      send({ jsonrpc: "2.0", id: req.id, result: {} });
      return;
    }

    if (req.method === "tools/list") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          tools: [
            {
              name: "list_zed_themes",
              description:
                "Lista los temas disponibles en https://zed-themes.com/ con caché local y opción de filtrar.",
              inputSchema: {
                type: "object",
                properties: {
                  filter: {
                    type: "string",
                    description:
                      "Texto opcional para filtrar temas (ej. 'dark', 'nord', 'catppuccin')",
                  },
                  force_refresh: {
                    type: "boolean",
                    description:
                      "Si es true, ignora la caché local y descarga el catálogo actualizado.",
                  },
                },
              },
            },
            {
              name: "list_installed_themes",
              description:
                "Lista los temas instalados actualmente en la carpeta local de Zed.",
              inputSchema: {
                type: "object",
                properties: {},
              },
            },
            {
              name: "preview_zed_theme",
              description:
                "Aplica una vista previa temporal de un tema en Zed sin instalarlo definitivamente.",
              inputSchema: {
                type: "object",
                properties: {
                  slug: {
                    type: "string",
                    description:
                      "Identificador (slug) del tema en zed-themes.com",
                  },
                  variant: {
                    type: "string",
                    description:
                      "Nombre o apariencia opcional de la variante ('dark', 'light', etc.)",
                  },
                },
                required: ["slug"],
              },
            },
            {
              name: "install_zed_theme",
              description:
                "Descarga un tema desde https://zed-themes.com/, lo guarda en la carpeta de temas de Zed y lo activa.",
              inputSchema: {
                type: "object",
                properties: {
                  slug: {
                    type: "string",
                    description:
                      "Identificador (slug) del tema en zed-themes.com",
                  },
                  variant: {
                    type: "string",
                    description:
                      "Nombre o apariencia opcional de la variante a activar",
                  },
                },
                required: ["slug"],
              },
            },
            {
              name: "uninstall_zed_theme",
              description:
                "Elimina un tema instalado de la carpeta de temas de Zed y restaura el tema por defecto si estaba activo.",
              inputSchema: {
                type: "object",
                properties: {
                  slug: {
                    type: "string",
                    description: "Slug del tema instalado a eliminar",
                  },
                },
                required: ["slug"],
              },
            },
            {
              name: "random_zed_theme",
              description:
                "Descarga, instala y activa un tema aleatorio desde https://zed-themes.com/.",
              inputSchema: {
                type: "object",
                properties: {},
              },
            },
          ],
        },
      });
      return;
    }

    if (req.method === "tools/call") {
      const toolName = req.params?.name;
      const args = req.params?.arguments || {};

      if (toolName === "list_zed_themes") {
        const catalog = await fetchThemeCatalog(Boolean(args.force_refresh));
        const installedMap = getInstalledThemesMap();
        const filter = (args.filter || "").trim().toLowerCase();
        const filtered = filter
          ? catalog.filter(
              (item) =>
                item.slug.toLowerCase().includes(filter) ||
                item.name.toLowerCase().includes(filter)
            )
          : catalog;

        const listText =
          filtered.length > 0
            ? `Temas encontrados en ${BASE_URL} (${filtered.length}):\n\n` +
              filtered
                .map((item) => {
                  const mark = installedMap.has(item.slug)
                    ? " [instalado]"
                    : "";
                  return item.name
                    ? `- ${item.name} (${item.slug})${mark}`
                    : `- ${item.slug}${mark}`;
                })
                .join("\n")
            : `No se encontraron temas que coincidan con "${filter}".`;

        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text: listText }],
          },
        });
        return;
      }

      if (toolName === "list_installed_themes") {
        const installedMap = getInstalledThemesMap();
        const text =
          installedMap.size > 0
            ? `Temas instalados (${installedMap.size}):\n\n` +
              Array.from(installedMap.values())
                .map((entry) => {
                  const vars = entry.variants
                    .map((v) => `${v.name} [${v.appearance}]`)
                    .join(", ");
                  return `- ${entry.familyName} (${entry.slug}): ${vars}`;
                })
                .join("\n")
            : "No hay temas personalizados instalados en Zed.";

        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text: text }],
          },
        });
        return;
      }

      if (toolName === "preview_zed_theme") {
        const { slug, data } = await fetchThemeJson(args.slug || "");
        const { variant } = selectVariant(data, args.variant || 0);
        const baseName = variant?.name || slug;
        const previewName = `${baseName} [Preview]`;

        const themesDir = getZedThemesDir();
        fs.mkdirSync(themesDir, { recursive: true });
        for (const f of fs.readdirSync(themesDir)) {
          if (f.startsWith("zed-themes-preview") && f.endsWith(".json")) {
            try {
              fs.unlinkSync(path.join(themesDir, f));
            } catch {}
          }
        }

        const previewPayload = {
          ...data,
          name: previewName,
          themes: data.themes.map((t) =>
            t.name === baseName ? { ...t, name: previewName } : t
          ),
        };

        const previewPath = path.join(
          themesDir,
          `zed-themes-preview-${Date.now()}.json`
        );
        fs.writeFileSync(
          previewPath,
          JSON.stringify(previewPayload, null, 2),
          "utf8"
        );

        await applyThemeToZedSettings(
          null,
          previewName,
          variant?.appearance || "dark",
          750
        );

        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [
              {
                type: "text",
                text: `Vista previa temporal de '${baseName}' (${slug}) aplicada en Zed.`,
              },
            ],
          },
        });
        return;
      }

      if (toolName === "install_zed_theme") {
        const resultMsg = await installThemeToDisk(
          args.slug || "",
          true,
          args.variant || 0
        );
        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text: resultMsg }],
          },
        });
        return;
      }

      if (toolName === "uninstall_zed_theme") {
        const resultMsg = uninstallThemeFromDisk(args.slug || "");
        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text: resultMsg }],
          },
        });
        return;
      }

      if (toolName === "random_zed_theme") {
        const resultMsg = await installRandomTheme();
        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text: resultMsg }],
          },
        });
        return;
      }

      send({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32601, message: `Herramienta desconocida: ${toolName}` },
      });
      return;
    }

    send({
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32601, message: `Método no soportado: ${req.method}` },
    });
  } catch (err) {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        isError: true,
        content: [{ type: "text", text: `Error: ${err.message}` }],
      },
    });
  }
});
