/**
 * Which connection the normal remote-desktop entry opens.
 *
 * The entry always drives this machine: the Workbench you are looking at runs
 * on the computer whose desktop you want, and stream and clipboard both route
 * by `connection_id` with `local-desktop` meaning this machine (which has no
 * clipboard bridge). Offering another HASHI instance from inside the remote
 * desktop added a second hop and could open an unreachable peer instead.
 */
export const LOCAL_DESKTOP = 'local-desktop';
