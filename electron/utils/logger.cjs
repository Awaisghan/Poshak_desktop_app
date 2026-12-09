const fs = require('fs');
const path = require('path');

const LOG_FILE_PATTERN = /^poshak-(\d{4}-\d{2}-\d{2})\.log$/;
const DEFAULT_RETENTION_DAYS = 30;

/**
 * Deletes log files older than retentionDays while never deleting today's log
 * or non-matching files.
 *
 * @param {string} logsDir
 * @param {number} [retentionDays=30]
 * @param {Date} [now=new Date()]
 * @returns {string[]} Deleted file names
 */
function pruneOldLogs(logsDir, retentionDays = DEFAULT_RETENTION_DAYS, now = new Date()) {
  const deleted = [];
  if (!logsDir || retentionDays < 1) return deleted;

  const todayPart = now.toISOString().slice(0, 10);
  const cutoffMs = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;

  let entries;
  try {
    entries = fs.readdirSync(logsDir, { withFileTypes: true });
  } catch {
    return deleted;
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = LOG_FILE_PATTERN.exec(entry.name);
    if (!match) continue;

    const fileDatePart = match[1];
    if (fileDatePart === todayPart) continue;

    const fileTimestamp = Date.parse(`${fileDatePart}T00:00:00.000Z`);
    if (Number.isNaN(fileTimestamp)) continue;

    if (fileTimestamp < cutoffMs) {
      try {
        fs.unlinkSync(path.join(logsDir, entry.name));
        deleted.push(entry.name);
      } catch {
        // Ignore individual file deletion errors
      }
    }
  }

  return deleted;
}

/**
 * Creates a structured file + console logger writing daily logs to logsDir.
 *
 * @param {string} logsDir
 * @param {boolean} [isDev=false]
 * @param {{ retentionDays?: number }} [options]
 */
function createLogger(logsDir, isDev = false, options = {}) {
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  pruneOldLogs(logsDir, retentionDays);

  function write(level, scope, message, meta) {
    const timestamp = new Date().toISOString();
    const datePart = timestamp.slice(0, 10);
    const logFile = path.join(logsDir, `poshak-${datePart}.log`);

    const entry = {
      timestamp,
      level,
      scope,
      message,
      ...(meta !== undefined ? { meta } : {}),
    };

    const line = JSON.stringify(entry) + '\n';

    try {
      fs.appendFileSync(logFile, line, 'utf8');
    } catch {
      // Avoid crashing the desktop app if disk logging fails
    }

    if (isDev || level === 'ERROR') {
      const consoleMethod =
        level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log;
      consoleMethod(`[${timestamp}] [${level}] [${scope}] ${message}`, meta ?? '');
    }
  }

  return {
    info: (scope, message, meta) => write('INFO', scope, message, meta),
    warn: (scope, message, meta) => write('WARN', scope, message, meta),
    error: (scope, message, meta) => write('ERROR', scope, message, meta),
  };
}

module.exports = {
  createLogger,
  pruneOldLogs,
  DEFAULT_RETENTION_DAYS,
};
