interface LabelledItem {
  labels: { name: string }[];
}

export function hasLabel(item: LabelledItem, label: string) {
  return item.labels.some(({ name }) => name.toLowerCase() === label.toLowerCase());
}

export function submissionBranch(ref: string) {
  const match = /^submissions\/([A-Za-z\d-]+)\/([A-Za-z\d][\w.-]{0,127})$/.exec(ref);
  return match ? { login: match[1], id: match[2] } : undefined;
}

export function isMemorySubmission(id: string) {
  return /^memory-[a-f0-9]{12}-[a-f0-9]{12}$/.test(id);
}

export function isSubmissionPull(item: LabelledItem, ref: string, sameRepository: boolean) {
  return sameRepository && hasLabel(item, 'superwiki-submission') && !!submissionBranch(ref);
}
