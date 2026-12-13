// Preload for the bot process started by the `arona()` Vite plugin.
//
// The bot is a child process with no IPC channel to the watcher. When the
// watcher dies (an IDE stop button or a signal that skips plugin cleanup), the
// bot is re-parented and exits instead of being orphaned.
process.on("disconnect", () => {
  process.exit(0);
});

const parent = process.ppid;
const watchdog = setInterval(() => {
  if (process.ppid !== parent) process.exit(0);
}, 1_000);
watchdog.unref();
