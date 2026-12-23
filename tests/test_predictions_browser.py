import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from signup_fixtures import email_code


def test_predictions_ui(browser, base_url):
    page = browser.new_page(viewport={'width': 360, 'height': 800})
    state = {'window': {'innings': 1, 'over': 3}, 'prediction': None, 'signedIn': False}
    ranking = []

    def predictions(route):
        if route.request.method == 'GET':
            route.fulfill(json=state)
        elif route.request.post_data_json['over'] == 3:
            assert route.request.post_data_json == {'innings': 1, 'over': 3, 'bucket': '6-10'}
            state['window'] = {'innings': 1, 'over': 4}
            ranking.append({'userId': 1, 'username': 'match_fan', 'points': 10})
            route.fulfill(status=409, json={'error': 'Predictions for that over are closed.'})
        else:
            assert route.request.post_data_json == {'innings': 1, 'over': 4, 'bucket': '11+'}
            state['prediction'] = {'bucket': '11+'}
            route.fulfill(status=201, json={'prediction': state['prediction']})

    page.route('**/api/matches/demo/predictions', predictions)
    page.route('**/api/matches/demo/leaderboard', lambda route: route.fulfill(json={'leaderboard': ranking}))
    page.route('**/api/auth/me', lambda route: route.fulfill(status=401, json={'error': 'Log in first.'}))
    page.goto(base_url)
    page.get_by_role('navigation', name='Match sections').get_by_role('link', name='Predict').click()
    panel = page.get_by_role('region', name='Predict the over')
    leaderboard = page.get_by_role('region', name='Leaderboard')
    expect(leaderboard).to_contain_text('Scores appear after the first predicted over ends.')
    login = panel.get_by_role('button', name='Log in to predict')
    login.click()
    expect(page.get_by_role('dialog', name='Log in to Krikbuzz Live')).to_be_visible()
    page.keyboard.press('Escape')
    expect(login).to_be_focused()

    state['signedIn'] = True
    page.reload()
    expect(panel).to_contain_text('Over 3')
    expect(panel).not_to_contain_text('Innings 1')
    submit = panel.get_by_role('button', name='Submit prediction')
    expect(submit).to_be_disabled()
    panel.get_by_role('radio', name='6-10', exact=True).check()
    submit.click()
    expect(panel.get_by_role('alert')).to_have_text('Predictions for that over are closed.')
    expect(panel).to_contain_text('Over 4')
    expect(leaderboard).to_contain_text('@match_fan')
    expect(leaderboard).to_contain_text('10 pts')
    panel.get_by_role('radio', name='11+', exact=True).check()
    submit.click()
    expect(panel.get_by_role('status')).to_have_text('Prediction saved · 11+ runs')
    expect(submit).to_have_count(0)
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.close()


def test_live_predictions(browser, base_url):
    page = browser.new_page()
    email = f'prediction-browser-{uuid4()}@example.com'
    signup = page.request.post(f'{base_url}/api/auth/signup', data={
        'email': email,
        'username': 'predict_' + uuid4().hex[:16],
        'password': f'Local fixture {uuid4()}',
    })
    assert signup.status == 202
    verified = page.request.post(f'{base_url}/api/auth/signup/verify', data={'code': email_code(email)})
    assert verified.status == 201
    page.goto(f'{base_url}/#match-predictions', wait_until='domcontentloaded')
    panel = page.get_by_role('region', name='Predict the over')
    expect(panel.get_by_role('radio', name='6-10', exact=True)).to_be_visible()
    panel.get_by_role('radio', name='6-10', exact=True).check()
    panel.get_by_role('button', name='Submit prediction').click()
    expect(panel).to_contain_text('Prediction saved · 6-10 runs')
    page.reload(wait_until='domcontentloaded')
    expect(panel).to_contain_text('Prediction saved · 6-10 runs')
    page.close()


if __name__ == '__main__':
    url = os.environ.get('KRIKBUZZ_TEST_URL', 'http://127.0.0.1:5173')
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_predictions_ui(browser, url)
        if os.environ.get('KRIKBUZZ_TEST_LIVE') == '1':
            test_live_predictions(browser, url)
        browser.close()
    print('Predictions browser tests passed.')
