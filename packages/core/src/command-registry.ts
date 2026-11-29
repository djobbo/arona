/** A name-keyed collection of bot commands. */
export interface CommandRegistry<Command extends { readonly name: string }> {
  readonly size: number;
  add(command: Command): CommandRegistry<Command>;
  addAll(commands: Iterable<Command>): CommandRegistry<Command>;
  get(name: string): Command | undefined;
  has(name: string): boolean;
  remove(name: string): boolean;
  list(): ReadonlyArray<Command>;
  names(): ReadonlyArray<string>;
  clear(): void;
  [Symbol.iterator](): IterableIterator<Command>;
}

/**
 * Creates a name-keyed command collection.
 *
 * The latest definition for a name wins, mirroring Discord application-command
 * registration.
 */
export const makeCommandRegistry = <
  Command extends { readonly name: string },
>(): CommandRegistry<Command> => {
  const commands = new Map<string, Command>();

  const registry: CommandRegistry<Command> = {
    get size() {
      return commands.size;
    },
    add(command) {
      commands.set(command.name, command);
      return registry;
    },
    addAll(next) {
      for (const command of next) registry.add(command);
      return registry;
    },
    get(name) {
      return commands.get(name);
    },
    has(name) {
      return commands.has(name);
    },
    remove(name) {
      return commands.delete(name);
    },
    list() {
      return [...commands.values()];
    },
    names() {
      return [...commands.keys()];
    },
    clear() {
      commands.clear();
    },
    [Symbol.iterator]() {
      return commands.values();
    },
  };

  return registry;
};
