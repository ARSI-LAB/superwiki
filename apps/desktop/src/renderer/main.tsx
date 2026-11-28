import { curatorLoader, settingsLoader, draftsLoader } from './loaders';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, redirect, RouterProvider, useNavigate, useRouteError } from 'react-router-dom';
import { api, errorText } from './model';
import { Shell } from './Shell';
import { Curator, Onboarding, Projects, Settings, Welcome } from './Project';
import { WikiEditor, editorLoader } from './WikiEditor';
import { Knowledge } from './Knowledge';
import { ActivityList } from './Activity';
import { Messages } from './Messages';
import { Drafts } from './Drafts';
import './workbench.css';

function LoadError() {
  const error = useRouteError();
  const navigate = useNavigate();
  return (
    <main className="welcome">
      <div className="chrome" />
      <div className="form-page">
        <h1>无法打开工作台</h1>
        <div className="panel">
          <p role="alert" className="error">{errorText(error)}</p>
          <button className="primary" onClick={() => void navigate('/')}>重新加载</button>
          <button className="secondary" onClick={() => void navigate('/projects')}>切换项目</button>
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
    shouldRevalidate: () => true,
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
          return redirect(home.project ? '/knowledge' : home.team ? '/settings' : home.teams.length ? '/projects' : '/welcome');
        },
      },
      { path: 'projects', Component: Projects },
      { path: 'welcome', Component: Welcome },
      ...['create', 'init', 'join'].map((path) => ({ path, Component: Onboarding })),
      { path: 'editor', Component: WikiEditor, loader: editorLoader },
      { path: 'knowledge', Component: Knowledge, loader: () => api.knowledge() },
      { path: 'settings', Component: Settings, loader: settingsLoader },
      { path: 'curator', Component: Curator, loader: curatorLoader },
      { path: 'messages', Component: Messages },
      { path: 'drafts', Component: Drafts, loader: draftsLoader },
      ...['tasks', 'submissions', 'bounties', 'reviews'].map((path) => ({
        path,
        Component: ActivityList,
      })),
    ],
  },
]);
createRoot(document.getElementById('app')!).render(<RouterProvider router={router} />);
