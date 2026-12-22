import os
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
    expect(page.locator('.replay-score')).to_have_count(0)
    page.get_by_role('checkbox', name='Show score at this delivery').check()
    expect(page.locator('.replay-score')).to_have_text('4/0 after 0.1 overs')

    reopened = context.new_page()
    requests = []
    sockets = []
    reopened.on('request', lambda request: requests.append(request.url))
    reopened.on('websocket', lambda socket: sockets.append(socket.url))
    reopened.goto(base_url, wait_until='domcontentloaded')
    resumed = reopened.get_by_role('list', name='Watched deliveries')
    expect(resumed.get_by_role('listitem')).to_have_count(1)
    expect(reopened.locator('.replay-score')).to_have_count(0)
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
    reopened.get_by_role('button', name='Show live match').click()
    expect(reopened.get_by_role('region', name='Scoreboard')).to_be_visible()
    expect(reopened.get_by_role('button', name='Spoiler-free replay')).to_be_focused()
    expect(page.get_by_role('region', name='Scoreboard')).to_have_count(0)
    assert reopened.evaluate('document.documentElement.scrollWidth <= innerWidth')
    context.close()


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
        if os.environ.get('KRIKBUZZ_TEST_LIVE') == '1':
            test_recorded_replay(browser, url)
        browser.close()
    print('Spoiler-free browser checks passed for limited playback, saved progress, and cross-tab mode.')
