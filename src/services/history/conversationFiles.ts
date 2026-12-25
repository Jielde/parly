// Saved conversations on disk: one JSON file each, in the app's private
// folder. The manifest turns Android's backup off, so they stay on the phone.

import * as RNFS from '@dr.pogodin/react-native-fs';
import { errorMessage } from '../../app/errors';
import { parseJson } from '../../app/json';
import { decodeSavedConversation, type SavedConversation } from '../../app/savedConversation';
import { log } from '../log/logStore';

/** The part of react-native-fs this needs. */
export interface HistoryFs {
  readonly DocumentDirectoryPath: string;
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  readDir(path: string): Promise<readonly { readonly name: string; readonly path: string }[]>;
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, contents: string, encoding: 'utf8'): Promise<void>;
  moveFile(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface ConversationFiles {
  loadAll(): Promise<readonly SavedConversation[]>;
  save(conversation: SavedConversation): Promise<void>;
  /** Rejects when the file is still there: "deleted" must be true. */
  remove(id: string): Promise<void>;
}

export function conversationFilesOn(fs: HistoryFs): ConversationFiles {
  const folder = `${fs.DocumentDirectoryPath}/conversations`;
  const pathOf = (id: string) => `${folder}/${id}.json`;

  // One operation at a time: a turn saved while the one before it is still
  // being written, or a deletion racing a save, must land in order.
  let tail: Promise<void> = Promise.resolve();
  const inOrder = (work: () => Promise<void>): Promise<void> => {
    const done = tail.then(work);
    tail = done.catch(() => {});
    return done;
  };

  return {
    async loadAll() {
      if (!(await fs.exists(folder))) return [];
      const files = (await fs.readDir(folder)).filter((f) => f.name.endsWith('.json'));
      const read = await Promise.all(
        files.map(async (f) => {
          try {
            return decodeSavedConversation(parseJson(await fs.readFile(f.path, 'utf8')));
          } catch {
            return null;
          }
        }),
      );
      const conversations = read.filter((c) => c !== null);
      if (conversations.length < files.length) {
        log.warn(`[history] ${files.length - conversations.length} file(s) could not be read`);
      }
      return conversations;
    },

    save: (conversation) =>
      inOrder(async () => {
        try {
          await fs.mkdir(folder);
          // Beside, then over: a phone that dies mid-write keeps the old file.
          const part = `${pathOf(conversation.id)}.part`;
          await fs.writeFile(part, JSON.stringify(conversation), 'utf8');
          await fs.moveFile(part, pathOf(conversation.id));
        } catch (e) {
          log.warn(`[history] could not save: ${errorMessage(e)}`);
        }
      }),

    remove: (id) =>
      inOrder(async () => {
        for (const path of [pathOf(id), `${pathOf(id)}.part`]) {
          if (await fs.exists(path)) await fs.unlink(path);
        }
      }),
  };
}

export const conversationFiles = conversationFilesOn(RNFS);
