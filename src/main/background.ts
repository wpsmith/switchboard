/**
 * Test runs (e2e, acceptance) set SWITCHBOARD_BACKGROUND=1: no Dock icon, nothing takes focus, and no window is
 * ever put on screen. Windows still paint while hidden (paintWhenInitiallyHidden) and, with backgroundThrottling
 * off, keep a 'visible' page, so Playwright drives them as usual. Only exactly '1' counts; the installed app never sets it.
 */
export const isBackground = (env: Record<string, string | undefined> = process.env): boolean => env.SWITCHBOARD_BACKGROUND === '1';
