import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const SERVER = 'http://127.0.0.1:8787';
const password = (name: string) => `pass-${name}-1234`;

/** Signs the page's browser context in, creating the account when it does not exist yet. Returns the CSRF token. */
export const signIn = async (page: Page, name: string): Promise<{ req: APIRequestContext; csrf: string }> => {
  const req = page.context().request;
  const body = { username: name, password: password(name) };
  // Register first; a taken name means the account exists, so sign in instead.
  let res = await req.post(`${SERVER}/api/auth/register`, { data: body });
  if (!res.ok()) {
    res = await req.post(`${SERVER}/api/auth/login`, { data: body });
    expect(res.ok(), `sign in ${name}: ${await res.text()}`).toBeTruthy();
  }
  const me = (await (await req.get(`${SERVER}/api/auth/me`)).json()) as { csrf: string };
  return { req, csrf: me.csrf };
};

type Owner = { req: APIRequestContext; csrf: string; members: string[] };
const owners = new Map<string, Owner>();

/**
 * Opens a board as `name`. The first person to open a board owns it; later people are put
 * on its member list first so they walk straight in (the door itself has its own tests).
 */
export const open = async (page: Page, id: string, name: string, extra = ''): Promise<void> => {
  const me = await signIn(page, name);
  const o = owners.get(id);
  if (o) {
    if (!o.members.includes(name)) {
      o.members.push(name);
      const res = await o.req.put(`${SERVER}/api/boards/${id}/members`, { data: { members: o.members }, headers: { 'X-CSRF-Token': o.csrf } });
      expect(res.ok(), `members: ${await res.text()}`).toBeTruthy();
    }
  } else {
    owners.set(id, { ...me, members: [] });
  }
  await page.goto(`/?board=${id}${extra}`);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'online');
};
