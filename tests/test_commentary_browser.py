import json
import os
import re

from playwright.sync_api import expect, sync_playwright


def test_commentary_ui(browser, base_url):
    page = browser.new_page(viewport={'width': 360, 'height': 800})
    sockets = []
    first = {'type': 'ball', 'seq': 1, 'innings': 1, 'runs': 4, 'legal': True, 'wicket': False,
             'label': '4', 'batter': 'Iyer', 'commentary': 'Delivery · 4 runs.', 'commentaryPending': True}
    second = {**first, 'seq': 2, 'runs': 1, 'label': '1', 'commentary': 'Delivery · 1 run.'}
    page.route('**/api/matches', lambda route: route.fulfill(json={'matches': [{'id': 'demo', 'home': 'Mumbai', 'away': 'Bengaluru'}]}))
    page.route('**/api/matches/demo/balls?since=0', lambda route: route.fulfill(json={'balls': [first]}))
    page.route_web_socket(re.compile(r'/ws\?'), sockets.append)
    page.goto(base_url, wait_until='domcontentloaded')
    original = page.locator('[data-seq="1"]')
    expect(original).to_contain_text('Delivery · 4 runs.')
    expect(original).to_contain_text('AI commentary pending')
    expect(page.get_by_role('main').get_by_role('status')).to_have_text('Live')
    expect(original).to_be_in_viewport(ratio=1)
    prediction = page.get_by_role('region', name='Predict the over')
    assert original.bounding_box()['y'] < prediction.bounding_box()['y']

    socket = sockets[-1]
    socket.send(json.dumps(second))
    expect(page.get_by_role('region', name='Scoreboard')).to_contain_text('5/0')
    expect(original).to_contain_text('AI commentary pending')
    socket.send(json.dumps({'type': 'commentary', 'seq': 1, 'innings': 1, 'text': 'Four runs off Iyer’s bat.'}))
    expect(original).to_contain_text('AI commentary Four runs off Iyer’s bat.')
    latest = page.locator('[data-seq="2"]')
    socket.send(json.dumps({'type': 'commentary', 'seq': 2, 'innings': 1, 'text': None}))
    expect(latest).not_to_contain_text('AI commentary pending')
    expect(latest).to_contain_text('Delivery · 1 run.')
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.close()


if __name__ == '__main__':
    url = os.environ.get('KRIKBUZZ_TEST_URL', 'http://127.0.0.1:3001')
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_commentary_ui(browser, url)
        browser.close()
    print('AI commentary browser tests passed.')
