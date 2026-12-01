import { Assistant, AssistantLoadError } from './Assistant';
import { activityLoader, curatorLoader, settingsLoader, draftsLoader } from './loaders';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, redirect, RouterProvider, useNavigate, useRouteError } from 'react-router-dom';
import { api, errorText } from './model';
import { KnowledgeChat } from './KnowledgeChat';
import { ProjectHome } from './ProjectHome';
import { Shell } from './Shell';
import { Curator } from './Curator';
import { Onboarding, Projects, Welcome } from './Onboarding';
import { Settings } from './ProjectSettings';
import { WikiEditor, editorLoader } from './WikiEditor';
import { Knowledge } from './Knowledge';
import { ActivityList } from './Activity';
import { Drafts } from './Drafts';
import './workbench.css';
import './motion.css';

document.documentElement.classList.toggle('windows', navigator.platform.startsWith('Win'));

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
          <button className="primary" onClick={() => void navigate('/')}>
            重新加载
          </button>
          <button className="secondary" onClick={() => void navigate('/projects')}>
            切换项目
          </button>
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
      <div id="loading" role="status">
        正在打开工作台…
      </div>
    ),
    children: [
      {
        index: true,
        Component: () => null,
        loader: async () => {
          const home = await api.home();
          return redirect(
            home.project ? '/home' : home.team ? '/settings' : home.teams.length ? '/projects' : '/welcome',
          );
        },
      },
      {
        path: 'assistant',
        Component: Assistant,
        loader: () => api.assistant(),
        ErrorBoundary: AssistantLoadError,
      },
      { path: 'ask', Component: KnowledgeChat },
      { path: 'home', Component: ProjectHome },
      { path: 'projects', Component: Projects },
      { path: 'welcome', Component: Welcome },
      ...['create', 'init', 'join'].map((path) => ({ path, Component: Onboarding })),
      { path: 'editor', Component: WikiEditor, loader: editorLoader },
      { path: 'knowledge', Component: Knowledge, loader: () => api.knowledge() },
      { path: 'settings', Component: Settings, loader: settingsLoader },
      { path: 'curator', Component: Curator, loader: curatorLoader },
      { path: 'drafts', Component: Drafts, loader: draftsLoader },
      ...['tasks', 'submissions', 'bounties', 'reviews'].map((path) => ({
        path,
        Component: ActivityList,
        loader: activityLoader,
      })),
    ],
  },
]);
createRoot(document.getElementById('app')!).render(<RouterProvider router={router} />);
