import { existsSync, unlinkSync, watch } from 'node:fs';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kinds, type Task } from './config.js';

type Command = 'scan' | 'refresh' | 'stop' | Task;
const commands: Command[] = ['stop', 'refresh', 'scan', ...kinds];

function mailbox(root: string, token: string) {
  return join(root, 'control-' + token);
}
function filename(command: Command) {
  return command === 'scan' || command === 'stop' || command === 'refresh' ? command : 'scan-' + command;
}

export function requestCommand(root: string, token: string, command: Command) {
  return writeFile(join(mailbox(root, token), filename(command)), '', { mode: 0o600 });
}
export function stopRequested(root: string, token: string) {
  return existsSync(join(mailbox(root, token), 'stop'));
}

export async function listenForCommands(
  root: string,
  token: string,
  receive: (command: Command) => void,
  onError: (error: Error) => void,
) {
  const dir = mailbox(root, token);
  await mkdir(dir, { mode: 0o700 });
  function drain(name?: string | null) {
    for (const command of commands) {
      const file = filename(command);
      if (name && name !== file) continue;
      if (command === 'stop') {
        if (stopRequested(root, token)) receive(command);
        continue;
      }
      try {
        unlinkSync(join(dir, file));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        onError(error as Error);
        return;
      }
      receive(command);
    }
  }
  try {
    // Windows file events use the resolved path even if the mailbox was opened through a short path.
    const watcher = watch(await realpath(dir), (_event, name) => drain(name));
    watcher.on('error', onError);
    // Requests may arrive between directory creation and watcher registration.
    drain();
    return async () => {
      watcher.close();
      await rm(dir, { recursive: true, force: true });
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
