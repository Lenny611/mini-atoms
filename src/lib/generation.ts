// Only a confirmed mount can complete the progress bar.
export function visibleProgress(
  activeProgress: number | undefined,
  publishedAndReady: boolean,
) {
  if (activeProgress !== undefined) return Math.min(activeProgress, 99);
  return publishedAndReady ? 100 : undefined;
}

export function accessLost(status?: number) {
  return status === 401 || status === 403 || status === 404;
}

export function pollInterval(activeJobId?: string, errorStatus?: number) {
  if (!activeJobId || accessLost(errorStatus)) return false;
  return 2000;
}
