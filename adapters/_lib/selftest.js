const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const url = await gotoSafe(page, P.url);
emit({ ok: true, url, title: await page.title() });
await task.finish({ keep: [] });
