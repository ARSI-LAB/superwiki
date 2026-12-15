import { Assistant } from './Assistant';
import { activityLoader, curatorLoader, settingsLoader, draftsLoader } from './loaders';
import { createRoot } from 'react-dom/client';
import {
  createMemoryRouter,
  redirect,
  RouterProvider,
  useNavigate,
  useNavigation,
  useRouteError,
} from 'react-router-dom';
import { api, errorText, labels } from './model';
import { Button, Heading } from './ui';
import { Icon } from './Icon';
import { KnowledgeChat } from './KnowledgeChat';
import { ProjectHome } from './ProjectHome';
import { Shell } from './Shell';
import { Curator } from './Curator';
import { Onboarding, Welcome } from './Onboarding';
import { SkillSetup } from './ProjectSkill';
import { Settings } from './ProjectSettings';
import { WikiEditor, editorLoader } from './WikiEditor';
import { Knowledge } from './Knowledge';
import { ActivityList } from './Activity';
import { Drafts } from './Drafts';
import './workbench.css';
import './settings.css';
import './drafts.css';
import './motion.css';

document.documentElement.classList.toggle('windows', navigator.platform.startsWith('Win'));

function AutomationLoadError({ title }: { title: string }) {
  const message = errorText(useRouteError());
  const navigate = useNavigate();
  const { state } = useNavigation();
  return (
    <section className="assistant-page">
      <Heading title={title} />
      <div className="panel">
        <h2>{title}暂时无法打开</h2>
        <p role="alert" className="error">
          {message}
        </p>
        <div className="actions">
          <Button disabled={state !== 'idle'} action={() => void navigate('.', { replace: true })}>
            重试
          </Button>
        </div>
      </div>
    </section>
  );
}

function LoadError() {
  const error = useRouteError();
  const navigate = useNavigate();
  return (
    <main className="welcome">
      <div className="chrome" />
      <div className="form-page">
        <h1>无法打开工作台</h1>
        <div className="panel">
          <p role="alert" className="error">
            {errorText(error)}
          </p>
          <div className="actions">
            <button type="button" className="primary" onClick={() => void navigate('/')}>
              重新加载
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => void navigate('/welcome', { state: { recover: true } })}
            >
              选择其他项目
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
const router = createMemoryRouter([
  {
    path: '/',
    Component: Shell,
    loader: () => api.home(),
    shouldRevalidate: ({ currentUrl, nextUrl }) =>
      !(currentUrl.pathname === '/home' && nextUrl.pathname === '/ask'),
    ErrorBoundary: LoadError,
    HydrateFallback: () => (
      <main className="welcome">
        <div className="chrome" aria-hidden="true" />
        <div className="startup">
          <span className="mark">
            <Icon name="brand" />
          </span>
          <strong>SuperWiki</strong>
          <div className="startup-status" role="status">
            <span className="share-spinner" aria-hidden="true" />
            正在打开工作台…
          </div>
        </div>
      </main>
    ),
    children: [
      {
        index: true,
        Component: () => null,
        loader: async () => {
          const home = await api.home();
          const offer = sessionStorage.getItem('offerProjectSkill');
          sessionStorage.removeItem('offerProjectSkill');
          if (
            home.project &&
            offer === JSON.stringify([home.project.dir, home.project.repo, home.project.projectId])
          )
            return redirect('/setup-skill');
          return redirect(home.project ? '/home' : '/welcome');
        },
      },
      {
        path: 'assistant',
        Component: Assistant,
        loader: () => api.assistant(),
        errorElement: <AutomationLoadError title={labels.assistant} />,
      },
      { path: 'ask', Component: KnowledgeChat },
      { path: 'home', Component: ProjectHome },
      { path: 'setup-skill', Component: SkillSetup },
      { path: 'welcome', Component: Welcome },
      { path: 'create', Component: Onboarding },
      { path: 'editor', Component: WikiEditor, loader: editorLoader },
      { path: 'knowledge', Component: Knowledge, loader: () => api.knowledge() },
      { path: 'settings', Component: Settings, loader: settingsLoader },
      {
        path: 'curator',
        Component: Curator,
        loader: curatorLoader,
        errorElement: <AutomationLoadError title={labels.curator} />,
      },
      { id: 'drafts', path: 'drafts', Component: Drafts, loader: draftsLoader },
      ...['tasks', 'submissions', 'bounties', 'teamTasks'].map((path) => ({
        path,
        Component: ActivityList,
        loader: activityLoader,
      })),
    ],
  },
]);
createRoot(document.getElementById('app')!).render(<RouterProvider router={router} />);
