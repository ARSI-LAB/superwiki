const paths: Record<string, string[]> = {
  sendUp: ['M12 19V5m-7 7 7-7 7 7'],
  home: ['m3 10 9-7 9 7M5 9v12h5v-7h4v7h5V9'],
  split: ['M3 4h18v16H3zM12 4v16'],
  close: ['m6 6 12 12M18 6 6 18'],
  git: ['M6 3v13m0-3c7 0 11-2 11-7', 'M8 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0M19 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0'],
  rename: ['m5 15 10-10 4 4L9 19l-5 1zM13 7l4 4'],
  trash: ['M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'],
  save: ['M4 3h13l3 3v15H4zM8 3v6h8V3M8 21v-7h8v7'],
  markdown: ['M2 5h20v14H2zM5 15V9l3 4 3-4v6m5-6v6m-2-2 2 2 2-2'],
  addFile: ['M5 3h9l4 4v3M14 3v4h4M5 3v18h8m4-9v8m-4-4h8'],
  code: ['m8 7-5 5 5 5m8-10 5 5-5 5'],
  check: ['m4 12 5 5L20 6'],
  copy: ['M9 9h12v12H9zM15 5V3H3v12h2'],
  alert: ['M12 5v9m0 4v1'],
  tree: ['M4 4h6v5H4zM14 14h6v5h-6zM7 9v7.5h7'],
  panel: ['M3 4h18v16H3zM9 4v16'],
  brand: ['M3 5.5 7 7l4 8 2-5 3 2 5-8M3 11.5l5.5 9 2.5-5m2-5 3.5 7 4.5-8'],
  connection: [
    'm10 14 4-4m-5 6-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m0 10a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1',
  ],
  folder: ['M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  file: ['M6 3h8l4 4v14H6z', 'M14 3v5h4M9 12h6m-6 3h5'],
  plus: ['M12 5v14M5 12h14'],
  chevrons: ['m8 9 4-4 4 4m-8 6 4 4 4-4'],
  right: ['m9 6 6 6-6 6'],
  back: ['m14 5-7 7 7 7'],
  book: ['M12 6v14m0-14C9 4 5 4 3 5v13c3-1 6-1 9 2 3-3 6-3 9-2V5c-2-1-6-1-9 1z'],
  drafts: ['M4 13h5l1 3h4l1-3h5m-16 0 3-8h10l3 8v6H4z'],
  tasks: ['m8 12 2.5 2.5L16 9'],
  submissions: ['M5 4h11l3 3v13H5zM9 9h5m-5 4h6m-6 4h4'],
  conversation: ['M4 4h16v12H9l-5 4zM8 8h8m-8 4h5'],
  bounty: ['M5 5h14v11H9l-4 3zM10 9a2 2 0 1 1 3 1.7c-.6.4-1 .8-1 1.3m0 2h.01'],
  reviews: ['M4 12s3-6 8-6 8 6 8 6-3 6-8 6-8-6-8-6z'],
  activity: ['M3 12h4l3-7 4 14 3-7h4'],
  history: ['M3 4v6h5M3 10a9 9 0 1 1 2 8M12 7v5l4 2'],
  clock: ['M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2'],
  done: ['M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6'],
  merge: [
    'M8 5a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 1 1 4.6 0ZM8 19a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 1 1 4.6 0ZM21 16a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 1 1 4.6 0ZM5.7 7.3v9.4M5.7 8Q7 16 16.4 16',
  ],
  arrow: ['M4 12h16m-6-6 6 6-6 6'],
  more: ['M5 12h.01M12 12h.01M19 12h.01'],
  warning: ['M12 4 2 21h20ZM12 10v4m0 3h.01'],
  play: ['M6 4 20 12 6 20Z'],
  admin: ['M4 7h16M4 17h16'],
  search: ['m15 15 4.5 4.5'],
  create: ['M8 3v18m3-9h5m-2.5-2.5v5'],
  join: ['M10 5h9v14h-9M3 12h11m-4-4 4 4-4 4'],
  refresh: ['M20 10a8 8 0 1 0-1 7m1-13v6h-6'],
  external: ['M14 4h6v6m0-6-9 9m-1-7H5v14h14v-5'],
};

export function Icon({ name }: { name: string }) {
  return (
    <svg className="app-icon" viewBox="0 0 24 24" aria-hidden="true">
      {(name === 'toggleOn' || name === 'toggleOff') && (
        <>
          <rect x="2" y="6" width="20" height="12" rx="6" />
          <circle cx={name === 'toggleOn' ? 16 : 8} cy="12" r="3" fill="currentColor" />
        </>
      )}
      {name === 'tasks' && <rect x="4" y="4" width="16" height="16" rx="3" />}
      {name === 'create' && <rect x="4" y="3" width="15" height="18" rx="2" />}
      {paths[name]?.map((d) => (
        <path key={d} d={d} />
      ))}
      {name === 'reviews' && <circle cx="12" cy="12" r="2.5" />}
      {name === 'search' && <circle cx="10.5" cy="10.5" r="5.5" />}
      {name === 'admin' && (
        <>
          <circle cx="8" cy="7" r="2" />
          <circle cx="15" cy="17" r="2" />
        </>
      )}
    </svg>
  );
}
