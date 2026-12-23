import os
from datetime import datetime, timedelta, timezone

from playwright.sync_api import expect, sync_playwright


def test_bonus(browser, base_url):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, reduced_motion='reduce')
    state = {'seq': 10, 'counts': {}, 'myReaction': None, 'matchBreak': {
        'seq': 10, 'kind': 'strategic', 'endsAt': (datetime.now(timezone.utc) + timedelta(minutes=1)).isoformat(),
        'totals': [0, 0, 0], 'myVote': None, 'correct': None,
    }}
    writes = []

    def crowd(route):
        if route.request.method == 'POST':
            action = route.request.post_data_json
            writes.append(action)
            if 'reaction' in action:
                state['counts']['cheer'] = 1
                state['myReaction'] = 'cheer'
            else:
                state['matchBreak']['totals'][0] = 1
                state['matchBreak']['myVote'] = 0
        route.fulfill(json=state)

    page.route('**/api/auth/me', lambda route: route.fulfill(json={'user': {
        'id': 1, 'email': 'fan@example.test', 'username': 'test_fan', 'role': 'fan',
    }}))
    page.route('**/api/matches/demo/crowd', crowd)
    page.goto(base_url, wait_until='domcontentloaded')
    meter = page.get_by_role('region', name='Cheer meter')
    expect(page.get_by_text('@test_fan', exact=True)).to_be_visible()
    meter.get_by_role('button', name='Cheer, 0').click()
    expect(meter.get_by_role('button', name='Cheer, 1')).to_have_attribute('aria-pressed', 'true')
    prompt = page.get_by_role('region', name='What should the batting side do next?')
    expect(prompt).to_be_visible()
    prompt.get_by_role('button', name='Attack', exact=True).click()
    expect(prompt.get_by_text('Your answer is in.')).to_be_visible()
    assert writes == [{'reaction': 'cheer'}, {'breakSeq': 10, 'option': 0}]
    prompt.get_by_role('button', name='Dismiss break question').click()
    expect(prompt).to_be_hidden()

    page.get_by_role('link', name='Play', exact=True).click()
    game = page.get_by_role('region', name='Batting challenge')
    expect(game).to_be_focused()
    game.get_by_role('radio', name='Bengaluru').check()
    game.get_by_role('button', name='Start batting').click()
    expect(game.get_by_role('button', name='Face next ball')).to_be_focused()
    expect(game.get_by_role('group', name='Team scores')).to_be_in_viewport()
    page.clock.install()
    for _ in range(6):
        game.get_by_role('button', name='Face next ball').click()
        page.clock.run_for(1050)
        expect(game.get_by_role('status')).to_have_text('Swing now!')
        game.get_by_role('button', name='Swing', exact=True).click()
    expect(game.get_by_role('button', name='Play another over')).to_be_focused()
    expect(game.get_by_text('Total 36', exact=True)).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    page.reload()
    expect(game.get_by_text('Total 36', exact=True)).to_be_visible()
    page.close()


def test_batting_dismissals(browser, base_url):
    cases = ((400, 'Out! Too early.'), (1560, 'Out! Too late.'), (1800, 'Out! Missed the ball.'))
    for elapsed, outcome in cases:
        page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True, reduced_motion='reduce')
        page.add_init_script('Math.random = () => 0.7')
        page.goto(f'{base_url}/#match-play', wait_until='domcontentloaded')
        game = page.get_by_role('region', name='Batting challenge')
        game.get_by_role('button', name='Start batting').click()
        page.clock.install()
        page.clock.pause_at(page.evaluate('Date.now() + 1000'))
        game.get_by_role('button', name='Face next ball').tap()
        page.clock.run_for(1050)
        game.get_by_role('button', name='Swing', exact=True).tap()
        expect(game.get_by_role('status')).to_have_text('You scored 6. Bengaluru scored 4.')

        game.get_by_role('button', name='Face next ball').press('Space')
        expect(game.get_by_role('button', name='Swing', exact=True)).to_be_visible()
        page.clock.run_for(elapsed)
        if elapsed < 1750:
            game.get_by_role('button', name='Swing', exact=True).press('Space')
        expect(game.get_by_role('status')).to_have_text(outcome)
        expect(game.get_by_text('2/6 balls', exact=True)).to_be_visible()
        expect(game.get_by_role('button', name='Face next ball')).to_have_count(0)
        expect(game.get_by_role('button', name='Swing', exact=True)).to_have_count(0)
        expect(game.get_by_role('button', name='Play again')).to_be_focused()
        expect(game.get_by_text('Total 6', exact=True)).to_be_visible()
        expect(game.get_by_text('Total 8', exact=True)).to_be_visible()
        page.clock.run_for(2500)
        expect(game.get_by_text('Total 6', exact=True)).to_be_visible()
        expect(game.get_by_text('Total 8', exact=True)).to_be_visible()

        game.get_by_role('button', name='Play again').click()
        game.get_by_role('button', name='Start batting').click()
        expect(game.get_by_text('0/6 balls', exact=True)).to_be_visible()
        expect(game.get_by_role('button', name='Face next ball')).to_be_focused()
        page.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        url = os.environ.get('KRIKBUZZ_TEST_URL', 'http://127.0.0.1:3001')
        test_bonus(browser, url)
        test_batting_dismissals(browser, url)
        browser.close()
    print('Bonus browser checks passed for reactions, break voting, batting dismissals, and persistent totals.')
