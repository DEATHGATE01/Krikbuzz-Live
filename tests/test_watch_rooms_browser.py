import json
import os
from datetime import datetime, timezone

from playwright.sync_api import expect, sync_playwright


def test_room_workflow(browser, base_url):
    host = browser.new_page(viewport={'width': 390, 'height': 844})
    guest = browser.new_page(viewport={'width': 320, 'height': 740})
    token = 'a' * 43
    room_id = 'f19f706a-13fb-46f5-80d0-9369b5b0e765'
    public_messages, room_messages = [], []
    members = set()

    def fixture(page, user_id, username):
        room = {'id': room_id, 'name': 'Cousins match night', 'owner': user_id == 1}
        now = datetime.now(timezone.utc).isoformat()

        def rooms(route):
            if route.request.method == 'GET':
                route.fulfill(json={'rooms': [room] if user_id in members else []})
            else:
                assert route.request.post_data_json == {'name': room['name']}
                members.add(user_id)
                route.fulfill(status=201, json={'room': room, 'invite': {'token': token, 'expiresAt': now}})

        def join(route):
            assert route.request.post_data_json == {'token': token}
            members.add(user_id)
            route.fulfill(json={'room': room})

        def chat(route, messages):
            if route.request.method == 'GET':
                route.fulfill(json={'messages': messages})
            else:
                message = {'id': len(messages) + 1, 'text': route.request.post_data_json['text'],
                           'author': {'id': user_id, 'username': username}, 'createdAt': now}
                messages.append(message)
                route.fulfill(status=201, json={'message': message})

        page.route('**/api/auth/me', lambda route: route.fulfill(json={'user': {
            'id': user_id, 'username': username, 'email': f'{username}@example.test', 'role': 'fan',
        }}))
        page.route('**/api/matches/demo/rooms', rooms)
        page.route('**/api/matches/demo/rooms/join', join)
        page.route(f'**/api/matches/demo/rooms/{room_id}/chat', lambda route: chat(route, room_messages))
        page.route('**/api/matches/demo/chat', lambda route: chat(route, public_messages))
        page.route_web_socket('**/ws?*', lambda _socket: None)

    fixture(host, 1, 'watch_host')
    fixture(guest, 2, 'watch_guest')
    host.goto(f'{base_url}/#match-chat', wait_until='domcontentloaded')
    expect(host.get_by_text('@watch_host', exact=True)).to_be_visible()
    host.get_by_role('button', name='Create watch room').click()
    host.get_by_role('textbox', name='Room name').fill('Cousins match night')
    host.get_by_role('button', name='Create room', exact=True).click()
    invite = host.get_by_role('textbox', name='Invite link')
    expect(invite).to_have_value(f'{base_url}/#watch-room={token}')
    expect(host.get_by_role('tab', name='Room chat')).to_have_attribute('aria-selected', 'true')
    expect(host.get_by_role('group', name='Live score')).to_be_in_viewport()
    notice = host.get_by_text('Room messages are sent to OpenRouter and DeepInfra for moderation.')
    expect(notice).to_be_visible()

    guest.goto(invite.input_value(), wait_until='domcontentloaded')
    expect(guest.get_by_text('@watch_guest', exact=True)).to_be_visible()
    guest.get_by_role('button', name='Join watch room').click()
    expect(guest.get_by_role('tab', name='Room chat')).to_have_attribute('aria-selected', 'true')
    room_field = host.get_by_role('textbox', name='Message')
    room_field.fill('Meet you in the room!')
    public_tab = host.get_by_role('tab', name='Public chat')
    public_tab.click()
    expect(notice).to_be_hidden()
    host.get_by_role('textbox', name='Message').fill('Great over, everyone.')
    public_tab.press('ArrowLeft')
    expect(host.get_by_role('tab', name='Room chat')).to_be_focused()
    expect(room_field).to_have_value('Meet you in the room!')
    host.get_by_role('button', name='Send to room').click()
    expect(guest.get_by_role('log')).to_contain_text('Meet you in the room!')

    guest.get_by_role('tab', name='Public chat').click()
    expect(guest.get_by_role('log')).not_to_contain_text('Meet you in the room!')
    room_messages.append({'id': 2, 'text': 'A new message while you read public chat.',
                          'author': {'id': 1, 'username': 'watch_host'}, 'createdAt': datetime.now(timezone.utc).isoformat()})
    expect(guest.get_by_role('tab', name='Room chat 1 unread')).to_be_visible()
    guest.get_by_role('tab', name='Room chat 1 unread').click()
    expect(guest.get_by_role('log')).to_contain_text('A new message while you read public chat.')
    expect(guest.get_by_role('tab', name='Room chat', exact=True)).to_be_visible()

    public_tab.click()
    expect(host.get_by_role('textbox', name='Message')).to_have_value('Great over, everyone.')
    host.get_by_role('button', name='Send to public chat').click()
    expect(host.get_by_role('log')).to_contain_text('Great over, everyone.')
    assert [item['text'] for item in public_messages] == ['Great over, everyone.']
    assert len(room_messages) == 2
    assert guest.evaluate('document.documentElement.scrollWidth <= innerWidth')
    host.close()
    guest.close()


def test_live_watch_rooms(browser, base_url, viewers):
    pages = [browser.new_page(viewport={'width': width, 'height': 844}) for width in (390, 320, 1050)]
    for page, viewer in zip(pages, viewers):
        page.context.add_cookies([{'name': 'krikbuzz_session', 'value': viewer['token'],
                                   'url': f'{base_url}/api/', 'httpOnly': True, 'sameSite': 'Strict'}])
    host, relative, outsider = pages
    host.goto(f'{base_url}/#match-chat', wait_until='domcontentloaded')
    expect(host.locator('.account-controls').get_by_text('Sign out', exact=True)).to_be_visible()
    host.get_by_role('button', name='New room').click()
    host.get_by_role('textbox', name='Room name').fill('Watch-party family room')
    host.get_by_role('button', name='Create room', exact=True).click()
    invite = host.get_by_role('textbox', name='Invite link')
    expect(invite).to_be_visible()
    relative.goto(invite.input_value(), wait_until='domcontentloaded')
    expect(relative.locator('.account-controls').get_by_text('Sign out', exact=True)).to_be_visible()
    relative.get_by_role('button', name='Join watch room').click()
    room_choice = relative.get_by_role('combobox', name='Watch room')
    expect(room_choice.locator('option:checked')).to_have_text('Watch-party family room')
    expect(relative.get_by_role('tab', name='Room chat')).to_have_attribute('aria-selected', 'true')
    outsider.goto(f'{base_url}/#match-chat', wait_until='domcontentloaded')
    expect(outsider.locator('.account-controls').get_by_text('Sign out', exact=True)).to_be_visible()
    expect(outsider.get_by_role('tab', name='Room chat')).to_have_count(0)

    room_message = 'I saved a seat for you in our private browser test.'
    host.get_by_role('textbox', name='Message').fill(room_message)
    host.get_by_role('button', name='Send to room').click()
    expect(relative.get_by_role('log')).to_contain_text(room_message)
    host.get_by_role('tab', name='Public chat').click()
    expect(host.get_by_role('log')).not_to_contain_text(room_message)
    public_message = 'Public browser test from the family room.'
    host.get_by_role('textbox', name='Message').fill(public_message)
    host.get_by_role('button', name='Send to public chat').click()
    expect(outsider.get_by_role('log')).to_contain_text(public_message)
    expect(outsider.get_by_role('log')).not_to_contain_text(room_message)
    relative.reload(wait_until='domcontentloaded')
    expect(relative.get_by_role('tab', name='Room chat')).to_have_attribute('aria-selected', 'true')
    expect(room_choice.locator('option:checked')).to_have_text('Watch-party family room')
    assert relative.evaluate('document.documentElement.scrollWidth <= innerWidth')
    for page in pages:
        page.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        url = os.environ.get('KRIKBUZZ_TEST_URL', 'http://127.0.0.1:3001')
        test_room_workflow(browser, url)
        fixtures = os.environ.get('KRIKBUZZ_WATCH_FIXTURES')
        if fixtures:
            test_live_watch_rooms(browser, url, json.loads(fixtures))
        browser.close()
    print('Watch room browser checks passed for invitations, both audiences, drafts, and unread counts.')
