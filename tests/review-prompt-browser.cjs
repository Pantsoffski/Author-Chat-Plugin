const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const {chromium, devices} = require(process.env.AUTHOR_CHAT_PLAYWRIGHT || 'playwright');

const instance = process.argv[2];
const ports = {rc: 8909, multi: 8919, floor: 8929};
assert.ok(Object.hasOwn(ports, instance));
const origin = `http://localhost:${ports[instance]}`;
const container = `acpp-213-qa-${instance}-web-1`;
const settings = '/wp-admin/admin.php?page=acppauthorchat-settings';
const review = 'https://wordpress.org/support/plugin/author-chat/reviews/#new-post';
const notice = '.acppauthorchat-review';
const field = 'acppauthorchat_dismiss_review';
const eightDays = 8 * 86400;
const sixDays = 6 * 86400;

function wp(...args) {
    return execFileSync('docker', ['exec', container, 'wp', '--allow-root', ...args], {encoding: 'utf8'}).trim();
}
const fixture = (...args) => wp('eval-file', '/harness/review-prompt-fixture.php', ...args.map(String));
const seed = (visits, age, locale = 'en_US') => fixture('seed', visits, age, locale);
const state = () => JSON.parse(fixture('state'));

async function openUser(browser, user = 'qa-admin', options = {}) {
    const context = await browser.newContext(options);
    await context.route('**/*', route => {
        const url = route.request().url();
        if (url.startsWith(origin + '/')) return route.continue();
        if (url === review.split('#')[0]) return route.fulfill({body: 'Review link verified in the test browser.'});
        return route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/wp-login.php');
    await page.locator('#user_login').fill(user);
    await page.locator('#user_pass').fill('author-chat-test-only');
    const loginResponse = page.waitForResponse(response => response.request().method() === 'POST' && response.url() === origin + '/wp-login.php');
    await page.locator('#wp-submit').click();
    const response = await loginResponse;
    assert.equal(response.status(), 302, 'Synthetic WordPress login did not redirect');
    await page.waitForURL(url => url.pathname.startsWith('/wp-admin'), {waitUntil: 'domcontentloaded'});
    return {context, page};
}

async function view(page, expected, url = settings) {
    const response = await page.goto(origin + url);
    assert.equal(response.status(), 200);
    assert.equal(await page.locator(notice).count(), expected);
}

async function main() {
    assert.equal(wp('eval', 'echo (int) AUTHOR_CHAT_SYNTHETIC_TESTS;'), '1');
    const browser = await chromium.launch({executablePath: process.env.AUTHOR_CHAT_CHROMIUM});
    try {
        seed(0, 0);
        const {page, context} = await openUser(browser);
        await view(page, 0, '/wp-admin/index.php');
        assert.equal(state(), false);
        const tabs = [page, await context.newPage(), await context.newPage()];
        await Promise.all(tabs.map(tab => view(tab, 0)));
        assert.match(state(), /^\d+:3$/);
        await view(page, 0);
        seed(3, sixDays);
        await view(page, 0);
        seed(1, eightDays);
        await view(page, 0);
        assert.match(state(), /:2$/);
        await view(page, 1);
        assert.equal(state(), 'shown');
        await view(page, 0);
        console.log('PASS: first visit, parallel first visits, both thresholds and one-time display');

        seed(2, eightDays);
        await view(page, 0, '/wp-admin/index.php');
        await view(page, 0, '/wp-admin/profile.php');
        assert.match(state(), /:2$/);
        const responses = await Promise.all(tabs.map(tab => tab.goto(origin + settings)));
        const html = await Promise.all(responses.map(response => response.text()));
        assert.equal(html.filter(body => body.includes('Have you tried Author Chat?')).length, 1);
        assert.equal(state(), 'shown');
        for (const data of [{[field]: 'invalid'}, {[`${field}[]`]: 'malformed'}]) {
            const response = await page.request.post(origin + settings, {form: data});
            assert.equal(response.status(), 403);
        }
        assert.equal(state(), 'shown');
        const secondaryKey = fixture('secondary');
        const second = await openUser(browser, 'qa-second');
        await view(second.page, 0);
        assert.match(wp('option', 'get', secondaryKey), /:1$/);
        await second.context.close();
        fixture('secondary', 'author');
        const author = await openUser(browser, 'qa-second');
        assert.equal((await author.page.goto(origin + settings)).status(), 403);
        assert.match(wp('option', 'get', secondaryKey), /:2$/);
        await author.context.close();
        console.log('PASS: one winning tab, settings-only scope, independent users, capability and nonce checks');

        if (instance === 'multi') {
            const slug = `review-${Date.now().toString(36)}`;
            const subsite = wp('site', 'create', '--slug=' + slug, '--title=Review other', '--email=qa@example.test', '--porcelain');
            const secondarySettings = '/' + slug + settings;
            const getSubsite = (...args) => wp('--url=' + origin + '/' + slug + '/', ...args);
            assert.ok(Number(subsite) > 1);
            assert.equal(getSubsite('eval', 'echo (int) get_option("acppauthorchat_review_prompt_1", false);'), '0');
            const winner = tabs[html.findIndex(body => body.includes('Have you tried Author Chat?'))];
            const nonce = await winner.locator(`input[name=${field}]`).inputValue();
            assert.equal((await page.request.post(origin + secondarySettings, {form: {[field]: nonce}})).status(), 403);
            await view(page, 0, secondarySettings);
            assert.match(getSubsite('option', 'get', 'acppauthorchat_review_prompt_1'), /:1$/);
            await view(page, 0, '/wp-admin/network/index.php');
            assert.equal(state(), 'shown');
            console.log('PASS: multisite per-site state, site-bound nonce and network admin exclusion');
        }
        await context.close();

        seed(2, eightDays);
        const noJS = await openUser(browser, 'qa-admin', {javaScriptEnabled: false});
        for (const button of ['Dismiss review request', "Don't show again"]) {
            seed(2, eightDays);
            await view(noJS.page, 1);
            const control = noJS.page.getByRole('button', {name: button, exact: true});
            await control.focus();
            const redirect = noJS.page.waitForResponse(response => response.status() === 303 && response.request().method() === 'POST');
            await control.press('Enter');
            await redirect;
            await view(noJS.page, 0);
            assert.equal(state(), 'shown');
        }
        seed(2, eightDays);
        await view(noJS.page, 1);
        const reviewLink = noJS.page.getByRole('link', {name: 'Leave a review'});
        assert.equal(await reviewLink.getAttribute('href'), review);
        await reviewLink.click();
        assert.equal(noJS.page.url(), review);
        await view(noJS.page, 0);
        await noJS.context.close();
        const networkFlag = instance === 'multi' ? ['--network'] : [];
        wp('plugin', 'deactivate', 'author-chat', ...networkFlag);
        wp('plugin', 'activate', 'author-chat', ...networkFlag);
        assert.equal(state(), 'shown');
        console.log('PASS: keyboard dismissal and review link without JavaScript, permanent state after reactivation');

        if (instance !== 'rc') return;
        for (const [locale, code, heading] of [['en_US', 'en', 'Have you tried Author Chat?'], ['pl_PL', 'pl', 'Czy znasz już Chat autorów?']]) {
            for (const [size, options] of [['desktop', {viewport: {width: 1440, height: 900}}], ['mobile', devices['Pixel 7']]]) {
                seed(2, eightDays, locale);
                const shot = await openUser(browser, 'qa-admin', options);
                await view(shot.page, 1);
                await shot.page.getByRole('heading', {name: heading}).waitFor();
                const box = await shot.page.locator(notice).boundingBox();
                assert.ok(box.x >= 0 && box.x + box.width <= shot.page.viewportSize().width);
                assert.ok(await shot.page.locator('link[href*="acppauthorchat-review-prompt.css"]').count());
                if (process.env.AUTHOR_CHAT_SCREENSHOTS) {
                    await shot.page.screenshot({path: path.join(process.env.AUTHOR_CHAT_SCREENSHOTS, `author-chat-review-${code}-${size}.png`)});
                }
                await shot.context.close();
            }
        }
        seed(0, 0);
        const chat = await openUser(browser);
        const problems = [];
        chat.page.on('pageerror', error => problems.push(error.message));
        chat.page.on('console', message => {
            if (/JQMIGRATE:/.test(message.text()) && message.type() === 'warning') problems.push(message.text());
        });
        await view(chat.page, 0, '/wp-admin/index.php');
        assert.equal(await chat.page.evaluate(() => jQuery.migrateVersion), '3.6.0');
        assert.ok(await chat.page.locator('#adminmenu svg').count());
        const menu = chat.page.locator('#toplevel_page_acppauthorchat-settings .wp-menu-image');
        assert.equal(await menu.count(), 1);
        assert.ok(await menu.evaluate(node => node.querySelector('svg') || ['dashicons-format-chat', 'dashicons-before'].every(name => node.classList.contains(name)) && getComputedStyle(node, '::before').content !== 'none' ? true : false));
        const chatMessage = `Browser chat ${Date.now()}`;
        await chat.page.locator('#acppauthorchat-message').fill(chatMessage);
        await chat.page.locator('#acppauthorchat-message').press('Enter');
        await chat.page.locator('#author-chat-area').getByText(chatMessage, {exact: true}).waitFor();
        assert.deepEqual(problems, []);
        await chat.context.close();
        console.log('PASS: English and Polish desktop/mobile, core SVG and plugin icon, jQuery Migrate 3.6.0 and browser chat send');
    } finally {
        await browser.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
