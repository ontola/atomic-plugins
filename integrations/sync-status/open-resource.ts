// @wc-ignore-file
type OpenResource = (
  subject: string,
) => Promise<{ status: 'opened'; subject: string }>;

export function withOpenResource<T extends { openResource?: OpenResource }>(
  store: T,
): T {
  const { ui } = store as T & {
    ui?: { openResource?: (subject: string) => Promise<unknown> };
  };
  const openResource = ui?.openResource?.bind(ui);
  if (store.openResource || !openResource) return store;

  return {
    ...store,
    async openResource(subject: string) {
      await openResource(subject);

      return { status: 'opened' as const, subject };
    },
  };
}
