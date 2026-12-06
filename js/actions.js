// Acyclic callback registry connecting independent UI modules to top-level orchestrators.

const noop = () => {};

export const actions = {
  render: noop,
  switchTab: noop,
  jumpToTask: noop,
  openDrawer: noop,
  closeDrawer: noop,
};

export function registerActions(handlers) {
  Object.assign(actions, handlers);
}
