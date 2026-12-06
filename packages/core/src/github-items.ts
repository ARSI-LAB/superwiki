interface LabelledItem {
  labels: { name: string }[];
}

export function hasLabel(item: LabelledItem, label: string) {
  return item.labels.some(({ name }) => name.toLowerCase() === label.toLowerCase());
}

export function submissionBranch(ref: string) {
  const match = /^submissions\/([A-Za-z\d-]+)\/([a-z0-9][a-z0-9_-]*)\/([A-Za-z\d][\w.-]{0,127})$/.exec(ref);
  return match ? { login: match[1], projectId: match[2]!, id: match[3]! } : undefined;
}

export function isSubmissionPull(item: LabelledItem, ref: string, sameRepository: boolean) {
  return sameRepository && hasLabel(item, 'superwiki-submission') && !!submissionBranch(ref);
}
