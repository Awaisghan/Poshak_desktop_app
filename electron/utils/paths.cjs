const fs = require('fs');
const path = require('path');

/**
 * Resolves all POSHAK runtime directories inside Electron's userData directory.
 * Keeping data in userData ensures app updates/reinstalls never wipe shop records.
 *
 * @param {string} userDataDir
 */
function resolveAppPaths(userDataDir) {
  if (!userDataDir || typeof userDataDir !== 'string') {
    throw new Error('userDataDir must be a non-empty string');
  }

  const root = path.resolve(userDataDir);
  const dataDir = path.join(root, 'data');

  return {
    userDataDir: root,
    dataDir,
    backupsDir: path.join(root, 'backups'),
    logsDir: path.join(root, 'logs'),
    imagesDir: path.join(root, 'images'),
    dbFile: path.join(dataDir, 'poshak.db'),
  };
}

/**
 * Ensures all required runtime directories exist.
 *
 * @param {ReturnType<typeof resolveAppPaths>} appPaths
 */
function ensureAppDirectories(appPaths) {
  const dirs = [
    appPaths.userDataDir,
    appPaths.dataDir,
    appPaths.backupsDir,
    appPaths.logsDir,
    appPaths.imagesDir,
  ];

  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Resolves a relative path inside baseDir and prevents directory traversal.
 *
 * @param {string} baseDir
 * @param {string} relativePath
 * @returns {string}
 */
function resolveSafeChildPath(baseDir, relativePath) {
  if (!relativePath || typeof relativePath !== 'string') {
    throw new Error('Invalid relative path');
  }

  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, relativePath);

  if (target !== resolvedBase && !target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path traversal detected');
  }

  return target;
}

module.exports = {
  resolveAppPaths,
  ensureAppDirectories,
  resolveSafeChildPath,
};
