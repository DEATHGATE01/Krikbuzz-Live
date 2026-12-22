import json
import os
import re
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


def test_chat_ui(browser, base_url):
    page = browser.new_page(viewport={'width': 360, 'height': 800})
    user = {'id': 1, 'email': 'chat@example.test', 'username': 'mumbai_fan', 'role': 'fan'}
    messages = []
    signed_in = False

    def account(route):
        route.fulfill(status=200 if signed_in else 401, json={'user': user} if signed_in else {'error': 'Log in first.'})

    def chat(route):
        if route.request.method == 'GET':
            route.fulfill(json={'messages': messages})
            return
        text = route.request.post_data_json['text']
        if text == 'fixture blocked message':
            route.fulfill(status=422, json={'error': 'This message was blocked by chat moderation.'})
            return
        message = {'id': 1, 'author': user, 'text': text, 'createdAt': '2026-01-01T00:00:00Z'}
        messages.append(message)
        route.fulfill(status=201, json={'message': message})

    page.route('**/api/auth/me', account)
    page.route('**/api/matches/demo/chat', chat)
    page.goto(base_url, wait_until='domcontentloaded')
    shortcuts = page.get_by_role('navigation', name='Match sections')
    shortcuts.get_by_role('link', name='Chat', exact=True).click()
    panel = page.get_by_role('region', name='Fan chat')
    log = panel.get_by_role('log')
    expect(log).to_contain_text('No messages yet.')
    panel.get_by_role('button', name='Log in to chat').click()
    expect(page.get_by_role('dialog', name='Log in to Krikbuzz Live')).to_be_visible()
    page.keyboard.press('Escape')

    signed_in = True
    page.reload(wait_until='domcontentloaded')
    field = panel.get_by_role('textbox', name='Message')
    send = panel.get_by_role('button', name='Send message')
    expect(send).to_be_disabled()
    activity = page.get_by_role('navigation', name='Activity panels')
    field.fill('Draft for the next over')
    activity.get_by_role('link', name='Predict', exact=True).click()
    expect(panel).to_be_hidden()
    activity.get_by_role('link', name='Chat', exact=True).click()
    expect(field).to_have_value('Draft for the next over')
    field.fill('fixture blocked message')
    send.click()
    expect(panel.get_by_role('alert')).to_have_text('This message was blocked by chat moderation.')
    expect(field).to_have_value('fixture blocked message')
    expect(log).not_to_contain_text('fixture blocked message')

    field.fill('What an over! 🏏')
    send.click()
    expect(log).to_contain_text('What an over! 🏏')
    expect(log).to_contain_text('@mumbai_fan')
    expect(field).to_have_value('')
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.close()


def test_live_chat(browser, base_url, fans):
    pages = []
    for fan in fans:
        page = browser.new_page()
        login = page.request.post(f'{base_url}/api/auth/login', data={'email': fan['email'], 'password': fan['password']})
        assert login.status == 200
        page.goto(f'{base_url}/#match-chat', wait_until='domcontentloaded')
        expect(page.locator('.account-controls').get_by_text('Sign out', exact=True)).to_be_visible()
        expect(page.get_by_role('region', name='Fan chat').get_by_text('Live', exact=True)).to_be_visible()
        pages.append(page)

    viewer, sender = pages
    outgoing = sender.get_by_role('region', name='Fan chat')
    incoming = viewer.get_by_role('region', name='Fan chat').get_by_role('log')
    delivery = viewer.locator('[data-seq]').first
    before = delivery.get_attribute('data-seq')
    assert before
    # Start moderation just after a delivery so a scheduled break does not consume its deadline.
    expect(delivery).not_to_have_attribute('data-seq', before, timeout=17000)
    before = delivery.get_attribute('data-seq')
    break_state = viewer.request.get(f'{base_url}/api/matches/demo/crowd').json()['matchBreak']
    if break_state and break_state['seq'] == int(before):
        expect(delivery).not_to_have_attribute('data-seq', before, timeout=17000)
        before = delivery.get_attribute('data-seq')

    message = f'Fixture delayed cricket update {uuid4()}'
    outgoing.get_by_role('textbox', name='Message').fill(message)
    outgoing.get_by_role('button', name='Send message').click()
    expect(outgoing.get_by_role('button', name='Sending…')).to_be_visible()
    expect(delivery).not_to_have_attribute('data-seq', before, timeout=2800)
    expect(incoming).to_contain_text(message)
    expect(incoming.get_by_text(message, exact=True)).to_have_count(1)
    expect(outgoing.get_by_role('log').get_by_text(message, exact=True)).to_have_count(1)
    viewer.reload(wait_until='domcontentloaded')
    expect(incoming).to_contain_text(message)
    for page in pages:
        page.close()


def test_mobile_chat_score(browser, base_url):
    first = {'type': 'ball', 'seq': 1, 'innings': 1, 'runs': 4, 'legal': True, 'wicket': False,
             'label': '4', 'commentary': 'A boundary off the first ball.'}
    user = {'id': 1, 'email': 'chat@example.test', 'username': 'mumbai_fan', 'role': 'fan'}
    messages = [{'id': index, 'author': user, 'text': f'Chat fixture {index}',
                 'createdAt': '2026-01-01T00:00:00Z'} for index in range(1, 25)]

    for width in (320, 390):
        page = browser.new_page(viewport={'width': width, 'height': 800}, is_mobile=True, has_touch=True)
        sockets = []
        page.route('**/api/auth/me', lambda route: route.fulfill(json={'user': user}))
        page.route('**/api/matches/demo/balls?since=0', lambda route: route.fulfill(json={'balls': [first]}))
        page.route('**/api/matches/demo/chat', lambda route: route.fulfill(json={'messages': messages}))
        page.route_web_socket(re.compile(r'/ws\?'), sockets.append)
        page.goto(base_url, wait_until='domcontentloaded')
        strip = page.get_by_role('group', name='Live score')
        expect(strip).to_have_count(0)
        open_chat = page.get_by_role('navigation', name='Match sections').get_by_role('link', name='Chat', exact=True)
        open_chat.click()
        overlay = page.get_by_role('dialog', name='Match activity')
        expect(overlay).to_be_visible()
        expect(strip).to_contain_text('Mumbai batting')
        expect(strip).to_contain_text('4/0')
        expect(strip).to_contain_text('0.1 overs')

        panel = page.get_by_role('region', name='Fan chat')
        log = panel.get_by_role('log')
        expect(log).to_contain_text('Chat fixture 24')
        log.evaluate('log => log.scrollTop = 0')
        expect(strip).to_be_in_viewport(ratio=1)

        page.set_viewport_size({'width': width, 'height': 410})
        field = panel.get_by_role('textbox', name='Message')
        field.fill('Following the score while typing')
        field.scroll_into_view_if_needed()
        overlay.locator('.activity-overlay-body').evaluate('body => body.scrollTop = body.scrollHeight')
        expect(field).to_be_focused()
        expect(field).to_be_in_viewport(ratio=1)
        expect(panel.get_by_role('button', name='Send message')).to_be_in_viewport(ratio=1)
        expect(strip).to_be_in_viewport(ratio=1)
        assert strip.bounding_box()['y'] + strip.bounding_box()['height'] <= field.bounding_box()['y']
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')

        sockets[-1].send(json.dumps({**first, 'seq': 2, 'runs': 0, 'wicket': True, 'label': 'W',
                                     'commentary': 'Wicket on the second ball.'}))
        expect(strip).to_contain_text('4/1')
        expect(strip).to_contain_text('0.2 overs')
        expect(field).to_have_value('Following the score while typing')
        expect(overlay.locator('.activity-overlay-body')).not_to_have_js_property('scrollTop', 0)
        page.keyboard.press('Escape')
        expect(overlay).to_have_count(0)
        expect(open_chat).to_be_focused()

        page.route('**/api/matches/demo/replay?*', lambda route: route.fulfill(json={
            'window': {'start': 1, 'end': 2}, 'balls': [], 'finished': False,
        }))
        page.goto(f'{base_url}/?replay=1', wait_until='domcontentloaded')
        expect(page.get_by_text('Spoiler-free replay', exact=True)).to_be_visible()
        expect(strip).to_have_count(0)
        page.close()


if __name__ == '__main__':
    url = os.environ.get('KRIKBUZZ_TEST_URL', 'http://127.0.0.1:5173')
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_chat_ui(browser, url)
        test_mobile_chat_score(browser, url)
        fixtures = os.environ.get('KRIKBUZZ_CHAT_FIXTURES')
        if fixtures:
            test_live_chat(browser, url, json.loads(fixtures))
            print('Two signed-in browsers received the same chat message while deliveries continued.')
        browser.close()
    print('Fan chat browser tests passed.')
