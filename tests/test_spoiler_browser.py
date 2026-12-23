import os
import re
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright


def test_spoiler_mode(browser, base_url):
    context = browser.new_context(viewport={'width': 360, 'height': 800})
    first = {'type': 'ball', 'seq': 21, 'innings': 3, 'runs': 4, 'legal': True, 'wicket': False,
             'label': '4', 'commentary': 'Opening drive for four.'}
    balls = [first, {**first, 'seq': 22, 'runs': 0, 'label': 'W', 'wicket': True, 'commentary': 'Second delivery wicket.'},
             {**first, 'seq': 23, 'runs': 6, 'label': '6', 'commentary': 'Final delivery six.'}]

    def replay(route):
        query = parse_qs(urlparse(route.request.url).query)
        after = int(query.get('after', [20])[0])
        through = int(query.get('through', [20])[0])
        route.fulfill(json={'window': {'start': 21, 'end': 23},
                            'balls': [ball for ball in balls if after < ball['seq'] <= through], 'finished': through >= 23})

    context.route('**/api/matches/demo/replay?*', replay)
    page = context.new_page()
    page.goto(base_url, wait_until='domcontentloaded')
    page.get_by_role('button', name='Spoiler-free replay').click()
    expect(page.get_by_role('heading', name='Mumbai vs Bengaluru')).to_be_focused()
    expect(page.get_by_role('region', name='Scoreboard')).to_have_count(0)
    expect(page.get_by_role('region', name='Cheer meter')).to_have_count(0)
    expect(page.get_by_role('navigation', name='Match sections')).to_have_count(0)
    feed = page.get_by_role('list', name='Watched deliveries')
    expect(feed.get_by_role('listitem')).to_have_count(0)
    page.get_by_role('button', name='Next delivery').click()
    expect(feed).to_contain_text('Opening drive for four.')
    expect(feed).not_to_contain_text('Second delivery wicket.')
    expect(page.locator('.replay-score')).to_have_text('4/0 after 0.1 overs')

    reopened = context.new_page()
    requests = []
    sockets = []
    reopened.on('request', lambda request: requests.append(request.url))
    reopened.on('websocket', lambda socket: sockets.append(socket.url))
    reopened.goto(base_url, wait_until='domcontentloaded')
    resumed = reopened.get_by_role('list', name='Watched deliveries')
    expect(resumed.get_by_role('listitem')).to_have_count(1)
    expect(reopened.locator('.replay-score')).to_have_text('4/0 after 0.1 overs')
    assert not sockets
    assert all('/api/' not in url or '/replay?' in url for url in requests)
    assert not any('cricket-ground' in url for url in requests)
    reopened.clock.install()
    reopened.get_by_role('button', name='Play replay', exact=True).click()
    reopened.clock.run_for(1650)
    expect(resumed).to_contain_text('Second delivery wicket.')
    reopened.get_by_role('button', name='Pause replay').click()
    reopened.clock.run_for(4000)
    expect(resumed).not_to_contain_text('Final delivery six.')
    reopened.get_by_role('button', name='Next delivery').click()
    expect(reopened.get_by_role('status')).to_have_text('You’ve reached the end of this replay.')
    reopened.get_by_role('button', name='Restart replay').click()
    expect(resumed.get_by_role('listitem')).to_have_count(0)
    reopened.get_by_role('button', name='Go live').click()
    expect(reopened.get_by_role('region', name='Scoreboard')).to_be_visible()
    expect(reopened.get_by_role('button', name='Spoiler-free replay')).to_be_focused()
    expect(page.get_by_role('region', name='Scoreboard')).to_have_count(0)
    assert reopened.evaluate('document.documentElement.scrollWidth <= innerWidth')
    context.close()


def test_reconnect_catch_up(browser, base_url):
    page = browser.new_page(viewport={'width': 390, 'height': 844})
    first = {'type': 'ball', 'seq': 1, 'innings': 1, 'runs': 4, 'legal': True, 'wicket': False,
             'label': '4', 'commentary': 'First ball for four.'}
    balls = [first, {**first, 'seq': 2, 'runs': 2, 'label': '2', 'commentary': 'The second ball goes for two.'},
             {**first, 'seq': 3, 'runs': 6, 'label': '6', 'commentary': 'Missed boundary.'},
             {**first, 'seq': 4, 'runs': 0, 'label': 'W', 'wicket': True, 'commentary': 'The live wicket.'}]
    sockets = []
    live_requests = []
    score_requests = []
    checkpoints = []
    connection_available = False

    def live_history(route):
        live_requests.append(route.request.url)
        route.fulfill(json={'balls': balls[:2] if len(live_requests) == 1 else balls})

    def replay(route):
        query = parse_qs(urlparse(route.request.url).query)
        if not connection_available:
            route.fulfill(status=503)
            return
        if 'seen' in query:
            checkpoints.append(int(query['seen'][0]))
        after = int(query.get('after', [0])[0])
        through = int(query.get('through', query.get('seen', [0]))[0])
        route.fulfill(json={'window': {'start': 1, 'end': 4},
                            'balls': [ball for ball in balls if after < ball['seq'] <= through], 'finished': through >= 4})

    def live_snapshot(route):
        score_requests.append(route.request.url)
        route.fulfill(json={'runs': 12, 'wickets': 1, 'innings': 1, 'overs': '0.4'})

    page.route('**/api/matches/demo/balls?since=0', live_history)
    page.route('**/api/matches/demo/replay?*', replay)
    page.route('**/api/matches/demo/live-score', live_snapshot)
    page.route_web_socket(re.compile(r'/ws\?'), sockets.append)
    page.goto(base_url, wait_until='domcontentloaded')
    live_score = page.get_by_role('region', name='Scoreboard')
    expect(live_score.get_by_role('status')).to_have_text('Live')
    expect(live_score).to_contain_text('6/0')
    sockets[0].close()
    expect(page.get_by_text('Catch up after a disconnect')).to_be_visible()
    expect(live_score).to_have_count(0)
    expect(page.locator('.replay-score')).to_have_text('6/0 after 0.2 overs')
    expect(page.get_by_role('status')).to_have_text('Waiting to reconnect…')

    connection_available = True
    page.get_by_role('button', name='Next delivery').click(timeout=7000)
    expect(page.locator('.replay-score')).to_have_text('12/0 after 0.3 overs')
    expect(page.get_by_text('The live wicket.', exact=True)).to_have_count(0)
    assert checkpoints == [2]
    assert len(live_requests) == len(sockets) == 1
    page.reload(wait_until='domcontentloaded')
    expect(page.locator('.replay-score')).to_have_text('12/0 after 0.3 overs')
    expect(live_score).to_have_count(0)
    assert not score_requests
    page.get_by_role('button', name='Reveal live score').click()
    expect(page.get_by_role('group', name='Live score')).to_contain_text('12/1')
    expect(page.get_by_role('group', name='Replay score')).to_contain_text('12/0')
    expect(live_score).to_have_count(0)
    page.get_by_role('button', name='Hide live score').click()
    expect(page.get_by_role('group', name='Live score')).to_have_count(0)
    page.get_by_role('button', name='Go live').click()
    expect(live_score).to_contain_text('12/1')
    page.close()


def test_recorded_replay(browser, base_url):
    page = browser.new_page(viewport={'width': 320, 'height': 740})
    page.goto(f'{base_url}/?replay=1', wait_until='domcontentloaded')
    expect(page.get_by_role('status')).to_have_text('Ready for the first ball.')
    feed = page.get_by_role('list', name='Watched deliveries')
    page.get_by_role('button', name='Next delivery').click()
    expect(feed.get_by_role('listitem')).to_have_count(1)
    first = feed.get_by_role('listitem').get_attribute('data-seq')
    page.reload(wait_until='domcontentloaded')
    expect(feed.get_by_role('listitem')).to_have_count(1)
    expect(feed.get_by_role('listitem')).to_have_attribute('data-seq', first)
    expect(page.get_by_role('region', name='Scoreboard')).to_have_count(0)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        url = os.environ.get('KRIKBUZZ_TEST_URL', 'http://127.0.0.1:3001')
        test_spoiler_mode(browser, url)
        test_reconnect_catch_up(browser, url)
        if os.environ.get('KRIKBUZZ_TEST_LIVE') == '1':
            test_recorded_replay(browser, url)
        browser.close()
    print('Spoiler-free browser checks passed for limited playback, saved progress, and cross-tab mode.')
