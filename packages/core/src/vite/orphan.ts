// Preload for the bot process started by the `arona()` Vite plugin.
//
// The bot is a child process with an IPC channel to the watcher. When the
// watcher dies (an IDE stop button or a signal that skips plugin cleanup), the
// channel disconnects and the bot exits instead of being orphaned.
process.on("disconnect", () => {
  process.exit(0);
});
