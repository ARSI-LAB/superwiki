import type { DesktopUpdate } from '../shared.js';

type DownloadedUpdate =
  { phase: 'manual'; reveal(): void } | { phase: 'ready'; install(onError: (error: unknown) => void): void };

export interface UpdateOffer {
  version: string;
  download(progress: (percent: number) => void): Promise<DownloadedUpdate | null>;
}

export type FindUpdate = (version: string) => Promise<UpdateOffer | undefined>;

export function createUpdateController(
  version: string,
  find?: FindUpdate,
  options: { autoDownload?: boolean; changed?: (update: DesktopUpdate) => void } = {},
) {
  let state: DesktopUpdate = { version, phase: 'idle' };
  let offer: UpdateOffer | undefined;
  let downloaded: DownloadedUpdate | null = null;

  function publish(next: DesktopUpdate) {
    state = next;
    options.changed?.(next);
  }

  function fail(error: unknown) {
    offer = undefined;
    downloaded = null;
    publish({ version, phase: 'error', error: error instanceof Error ? error.message : String(error) });
  }

  return {
    status: () => state,
    async check() {
      if (!find || !['idle', 'current', 'error', 'available'].includes(state.phase)) return state;
      const previous = state;
      publish({ version, phase: 'checking' });
      try {
        offer = await find(version);
        if (offer) {
          if (options.autoDownload) return downloadOffer(offer);
          publish({ version, phase: 'available', nextVersion: offer.version });
        } else publish({ version, phase: 'current' });
      } catch (error) {
        if (previous.phase === 'available') publish(previous);
        else fail(error);
      }
      return state;
    },
    async download() {
      return state.phase === 'available' && offer ? downloadOffer(offer) : state;
    },
    reveal() {
      if (downloaded?.phase === 'manual') downloaded.reveal();
    },
    install() {
      if (state.phase !== 'ready' || downloaded?.phase !== 'ready') throw Error('请先下载更新。');
      const installer = downloaded;
      publish({ ...state, phase: 'installing' });
      try {
        installer.install((error) => {
          if (downloaded === installer && state.phase === 'installing') fail(error);
        });
      } catch (error) {
        fail(error);
        throw error;
      }
    },
  };

  async function downloadOffer(selected: UpdateOffer) {
    const nextVersion = selected.version;
    publish({ version, nextVersion, phase: 'downloading', percent: 0 });
    let active = true;
    try {
      downloaded = await selected.download((progress) => {
        const percent = Math.round(progress);
        if (active && percent !== state.percent) publish({ ...state, percent });
      });
      publish({ version, nextVersion, phase: downloaded?.phase ?? 'available' });
    } catch (error) {
      fail(error);
    } finally {
      active = false;
    }
    return state;
  }
}
