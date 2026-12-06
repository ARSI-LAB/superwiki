import { useState } from 'react';
import { parseWikiAddress } from '@superwiki/core/onboarding';
import { Icon } from './Icon';
import { api, errorText } from './model';
import { Button, Modal } from './ui';
import { useWorkbench } from './workbench';

export function WikiPicker({
  selected,
  select,
  create,
  close,
}: {
  selected: string;
  select(repo: string): void;
  create(): void;
  close(): void;
}) {
  const { home, run, busy } = useWorkbench();
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState('');
  const [cloneError, setCloneError] = useState('');
  return (
    <Modal
      title="选择团队知识库"
      close={close}
      preventCancel={busy}
      actions={
        <>
          <Button
            kind="link"
            icon="folder"
            disabled={busy}
            action={() =>
              run(async () => {
                setCloneError('');
                setAddressError('');
                try {
                  const dir = await api.chooseDirectory('wiki');
                  if (dir) select(await api.wikiFromCheckout(dir));
                } catch (cause) {
                  setCloneError(errorText(cause));
                }
              })
            }
          >
            从本地克隆选择
          </Button>
          {selected && (
            <Button kind="link" icon="plus" disabled={busy} action={create}>
              创建团队知识库
            </Button>
          )}
          <Button disabled={busy} action={close}>
            取消
          </Button>
        </>
      }
    >
      <form
        id="wiki-address"
        onSubmit={(event) => {
          event.preventDefault();
          const repo = parseWikiAddress(address);
          if (!repo) {
            setAddressError('请输入 GitHub 仓库地址或 owner/repo。');
            return;
          }
          run(async () => select(repo));
        }}
      >
        <label htmlFor="wiki-repo">GitHub 仓库地址</label>
        <div className="wiki-address-row">
          <input
            id="wiki-repo"
            required
            value={address}
            aria-invalid={!!addressError}
            aria-describedby={addressError ? 'wiki-address-error' : undefined}
            onChange={(event) => {
              setAddress(event.target.value);
              setAddressError('');
              setCloneError('');
            }}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://github.com/owner/team-wiki"
          />
          <button type="submit" className="primary" disabled={busy || !address.trim()}>
            使用此知识库
          </button>
        </div>
        {addressError && (
          <p id="wiki-address-error" className="error" role="alert">
            {addressError}
          </p>
        )}
      </form>
      {cloneError && (
        <p className="error" role="alert">
          {cloneError}
        </p>
      )}
      {home.teams.length > 0 && (
        <section className="wiki-history" aria-label="本机已使用">
          <h3>本机已使用</h3>
          <div className="wiki-history-list">
            {Array.from(new Set(home.teams.map((t) => t.repo))).map((repo) => {
              const active = repo.toLowerCase() === selected.toLowerCase();
              return (
                <button
                  key={repo}
                  type="button"
                  aria-current={active || undefined}
                  disabled={busy}
                  onClick={() => select(repo)}
                >
                  <Icon name="book" />
                  <span>{repo}</span>
                  {active && <Icon name="check" />}
                </button>
              );
            })}
          </div>
        </section>
      )}
    </Modal>
  );
}
