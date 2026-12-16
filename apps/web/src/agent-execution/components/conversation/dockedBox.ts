// How tall a conversation docked on a page is — the one place for every docked conversation (a
// headless run's box, a hosted step session's thread). Sized to the pane it scrolls in, not the
// window: the CR page's detail pane is a size container (`DetailPlanSplit`), shorter than the window
// by the page's header, banners and tabs, so a share of the window overflows it. `100cqh` is that
// pane's height; the 14rem leaves the step card's own lines in view with it — its header and tabs
// above, the "Waiting for you" frame around it, the cost line under it. Outside a size container
// `cqh` falls back to the small viewport. Bounded either way, which is what lets `Thread` follow the
// newest line.
export const DOCKED_MAX_HEIGHT = 'max-h-[calc(100cqh-14rem)] min-h-64';
export const DOCKED_HEIGHT = 'h-[calc(100cqh-14rem)] min-h-64';
