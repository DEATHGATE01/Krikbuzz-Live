import json
import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


def fill_account_form(dialog, email, password, name=None):
    if name is not None:
        dialog.get_by_role('textbox', name='Display name').fill(name)
    dialog.get_by_role('textbox', name='Email').fill(email)
    dialog.get_by_label('Password', exact=True).fill(password)


def test_account_preview(browser, base_url):
    page = browser.new_page(viewport={'width': 360, 'height': 800})
    page.route('**/api/auth/me', lambda route: route.fulfill(status=401, json={'error': 'Log in first.'}))
    sign_up = page.get_by_role('button', name='Sign up', exact=True)
    user = {'id': 1, 'name': 'Preview Fan', 'email': 'preview@example.com', 'role': 'fan'}
    requests = []

    def submit_fixture(route):
        requests.append(json.loads(route.request.post_data))
        route.fulfill(status=201, json={'token': 'test-fixture', 'user': user})

    page.route('**/api/auth/signup', submit_fixture)
    page.route('**/api/auth/login', lambda route: route.fulfill(status=401, json={'error': 'Email or password is incorrect.'}))
    page.route('**/api/auth/logout', lambda route: route.fulfill(status=204))
    page.goto(base_url)
    page.get_by_role('button', name='Log in', exact=True).click()
    dialog = page.get_by_role('dialog')
    expect(dialog.get_by_role('heading')).to_have_text('Log in to Krikbuzz Live')
    fill_account_form(dialog, user['email'], 'Example only')
    dialog.get_by_role('button', name='Log in', exact=True).click()
    expect(dialog.get_by_role('alert')).to_have_text('Email or password is incorrect.')
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)

    sign_up.click()
    expect(dialog.get_by_role('heading')).to_have_text('Create your fan account')
    fill_account_form(dialog, user['email'], 'short', user['name'])
    assert not dialog.get_by_label('Password', exact=True).evaluate('(input) => input.validity.valid')
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    dialog.get_by_label('Password', exact=True).fill('Example only')
    dialog.get_by_role('button', name='Create account').click()
    expect(page.get_by_text(user['name'], exact=True)).to_be_visible()
    assert requests == [{'name': user['name'], 'email': user['email'], 'password': 'Example only'}]
    page.get_by_role('button', name='Sign out').click()
    expect(sign_up).to_be_visible()
    page.close()


def test_live_account(browser, base_url):
    page = browser.new_page()
    page.goto(base_url)
    email = f'browser-{uuid4()}@example.com'
    password = f'Local fixture {uuid4()}'
    sign_up = page.get_by_role('button', name='Sign up', exact=True)
    log_in = page.get_by_role('button', name='Log in', exact=True)
    page.get_by_role('button', name='Sign up', exact=True).click()
    dialog = page.get_by_role('dialog')
    fill_account_form(dialog, email, password, 'Browser Fan')
    dialog.get_by_role('button', name='Create account').click()
    expect(page.get_by_text('Browser Fan', exact=True)).to_be_visible()
    page.reload()
    expect(page.get_by_text('Browser Fan', exact=True)).to_be_visible()
    page.get_by_role('button', name='Sign out').click()
    expect(sign_up).to_be_visible()
    log_in.click()
    fill_account_form(dialog, email, 'wrong password')
    dialog.get_by_role('button', name='Log in', exact=True).click()
    expect(dialog.get_by_role('alert')).to_have_text('Email or password is incorrect.')
    dialog.get_by_label('Password', exact=True).fill(password)
    dialog.get_by_role('button', name='Log in', exact=True).click()
    expect(page.get_by_text('Browser Fan', exact=True)).to_be_visible()
    page.close()


if __name__ == '__main__':
    url = os.environ.get('KRIKBUZZ_TEST_URL', 'http://127.0.0.1:5173')
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_account_preview(browser, url)
        if os.environ.get('KRIKBUZZ_TEST_LIVE') == '1':
            test_live_account(browser, url)
        browser.close()
    print('Account browser tests passed.')
