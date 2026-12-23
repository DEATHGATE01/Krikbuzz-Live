import json
import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from signup_fixtures import email_code


def fill_account_form(dialog, email, password, username=None):
    if username is not None:
        dialog.get_by_role('textbox', name='Username').fill(username)
    dialog.get_by_role('textbox', name='Email').fill(email)
    dialog.get_by_label('Password', exact=True).fill(password)


def test_account_preview(browser, base_url):
    page = browser.new_page(viewport={'width': 360, 'height': 800})
    page.route('**/api/auth/me', lambda route: route.fulfill(status=401, json={'error': 'Log in first.'}))
    sign_up = page.get_by_role('button', name='Sign up', exact=True)
    user = {'id': 1, 'username': 'preview_fan', 'email': 'preview@example.com', 'role': 'fan'}
    requests = []

    def submit_fixture(route):
        requests.append(json.loads(route.request.post_data))
        route.fulfill(status=202, json={'verificationRequired': True})

    def verify_fixture(route):
        code = json.loads(route.request.post_data)['code']
        if code == '123456':
            route.fulfill(status=201, json={'user': user})
        else:
            route.fulfill(status=400, json={'error': 'That code is invalid or expired.'})

    page.route('**/api/auth/signup', submit_fixture)
    page.route('**/api/auth/signup/verify', verify_fixture)
    page.route('**/api/auth/login', lambda route: route.fulfill(status=401, json={'error': 'Email or password is incorrect.'}))
    page.route('**/api/auth/logout', lambda route: route.fulfill(status=204))
    page.goto(base_url)
    login = page.get_by_role('banner').get_by_role('button', name='Log in', exact=True)
    login.click()
    dialog = page.get_by_role('dialog')
    expect(dialog.get_by_role('heading')).to_have_text('Log in to Krikbuzz Live')
    fill_account_form(dialog, user['email'], 'Example only')
    dialog.get_by_role('button', name='Log in', exact=True).click()
    expect(dialog.get_by_role('alert')).to_have_text('Email or password is incorrect.')
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    expect(login).to_be_focused()

    sign_up.click()
    expect(dialog.get_by_role('heading')).to_have_text('Create your fan account')
    username_field = dialog.get_by_role('textbox', name='Username')
    expect(username_field).to_be_focused()
    expect(dialog.get_by_role('textbox', name='Display name')).to_have_count(0)
    fill_account_form(dialog, user['email'], '🔒' * 7, user['username'])
    username_field.fill('bad username')
    assert not username_field.evaluate('(input) => input.validity.valid')
    username_field.fill(user['username'])
    dialog.get_by_role('button', name='Send verification code').click()
    expect(dialog.get_by_role('alert')).to_have_text('Use at least 8 characters.')
    assert requests == []
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    password = 'jade 🧩🌿茶'
    field = dialog.get_by_label('Password', exact=True)
    field.fill('')
    page.context.grant_permissions(['clipboard-read', 'clipboard-write'])
    page.evaluate('(text) => navigator.clipboard.writeText(text)', password)
    field.focus()
    page.keyboard.press('Control+V')
    expect(field).to_have_value(password)
    dialog.get_by_role('button', name='Show password').click()
    expect(field).to_have_attribute('type', 'text')
    dialog.get_by_role('button', name='Hide password').click()
    expect(field).to_have_attribute('type', 'password')
    dialog.get_by_role('button', name='Send verification code').click()
    expect(dialog.get_by_role('heading')).to_have_text('Check your email')
    code = dialog.get_by_label('Email code')
    expect(code).to_be_focused()
    expect(dialog.get_by_label('Password', exact=True)).to_have_count(0)
    code.fill('654321')
    dialog.get_by_role('button', name='Verify email').click()
    expect(dialog.get_by_role('alert')).to_have_text('That code is invalid or expired.')
    code.fill('123456')
    dialog.get_by_role('button', name='Verify email').click()
    expect(page.get_by_text('@' + user['username'], exact=True)).to_be_visible()
    assert requests == [{'username': user['username'], 'email': user['email'], 'password': password}]
    page.get_by_role('button', name='Sign out').click()
    expect(sign_up).to_be_visible()
    page.close()


def test_admin_prompt(browser, base_url):
    page = browser.new_page(viewport={'width': 360, 'height': 800})
    user = {'id': 2, 'username': 'match_admin', 'email': 'admin@example.test', 'role': 'admin'}
    page.route('**/api/auth/me', lambda route: route.fulfill(status=401, json={'error': 'Log in first.'}))

    def login(route):
        code = json.loads(route.request.post_data).get('code')
        if code is None:
            route.fulfill(status=202, json={'mfaRequired': True})
        elif code == '123456':
            route.fulfill(status=200, json={'user': user})
        else:
            route.fulfill(status=401, json={'error': 'Authenticator code is incorrect or expired.'})

    page.route('**/api/auth/login', login)
    page.goto(base_url)
    page.get_by_role('banner').get_by_role('button', name='Log in', exact=True).click()
    dialog = page.get_by_role('dialog')
    fill_account_form(dialog, user['email'], 'Fixture-only password')
    dialog.get_by_role('button', name='Log in', exact=True).click()
    expect(dialog.get_by_role('heading')).to_have_text('Verify admin sign-in')
    field = dialog.get_by_label('Authenticator code')
    expect(field).to_be_focused()
    field.fill('654321')
    dialog.get_by_role('button', name='Verify and log in').click()
    expect(dialog.get_by_role('alert')).to_have_text('Authenticator code is incorrect or expired.')
    field.fill('123456')
    dialog.get_by_role('button', name='Verify and log in').click()
    expect(dialog).to_have_count(0)
    expect(page.get_by_text('@match_admin', exact=True)).to_be_visible()
    page.close()


def test_live_account(browser, base_url):
    page = browser.new_page()
    page.goto(base_url)
    email = f'browser-{uuid4()}@example.com'
    username = 'fan_' + uuid4().hex[:16]
    password = f'Local fixture {uuid4()}'
    sign_up = page.get_by_role('button', name='Sign up', exact=True)
    log_in = page.get_by_role('button', name='Log in', exact=True)
    page.get_by_role('button', name='Sign up', exact=True).click()
    dialog = page.get_by_role('dialog')
    fill_account_form(dialog, email, password, username)
    dialog.get_by_role('button', name='Send verification code').click()
    expect(dialog.get_by_role('heading')).to_have_text('Check your email')
    dialog.get_by_label('Email code').fill(email_code(email))
    dialog.get_by_role('button', name='Verify email').click()
    expect(page.get_by_text('@' + username, exact=True)).to_be_visible()
    page.reload()
    expect(page.get_by_text('@' + username, exact=True)).to_be_visible()
    page.get_by_role('button', name='Sign out').click()
    expect(sign_up).to_be_visible()
    log_in.click()
    fill_account_form(dialog, email, 'wrong password')
    dialog.get_by_role('button', name='Log in', exact=True).click()
    expect(dialog.get_by_role('alert')).to_have_text('Email or password is incorrect.')
    dialog.get_by_label('Password', exact=True).fill(password)
    dialog.get_by_role('button', name='Log in', exact=True).click()
    expect(page.get_by_text('@' + username, exact=True)).to_be_visible()
    page.close()


if __name__ == '__main__':
    url = os.environ.get('KRIKBUZZ_TEST_URL', 'http://127.0.0.1:5173')
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_account_preview(browser, url)
        test_admin_prompt(browser, url)
        if os.environ.get('KRIKBUZZ_TEST_LIVE') == '1':
            test_live_account(browser, url)
        browser.close()
    print('Account browser tests passed.')
