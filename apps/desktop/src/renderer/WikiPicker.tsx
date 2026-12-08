import { useState } from 'react';
import { parseWikiAddress } from '@superwiki/core/onboarding';
import { Icon } from './Icon';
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
  return (
    <Modal
      title="选择团队知识库"
      close={close}
      preventCancel={busy}
      actions={
        <>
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
        <p>
          请使用团队维护者提供的知识库地址，例如 team/knowledge。本地代码目录（例如
          storefront）在下一步单独选择。
        </p>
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
      {home.wikis.length > 0 && (
        <section className="wiki-history" aria-label="本机已使用">
          <h3>本机已使用</h3>
          <div className="wiki-history-list">
            {home.wikis.map((repo) => {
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
