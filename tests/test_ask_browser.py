import os
import re

from playwright.sync_api import expect, sync_playwright


def test_ask_ui(browser, base_url):
    page = browser.new_page(viewport={'width': 360, 'height': 800})
    questions = []

    def ask(route):
        assert route.request.method == 'POST'
        question = route.request.post_data_json['question']
        questions.append(question)
        if question == 'Who is the top scorer?':
            route.fulfill(json={'answer': 'Mehta leads this innings with 24 runs.'})
        else:
            route.fulfill(status=503, json={'error': 'Ask the match is temporarily unavailable.'})

    page.route('**/api/matches/demo/ask', ask)
    page.goto(base_url, wait_until='domcontentloaded')
    panel = page.get_by_role('region', name='Ask the match')
    shortcuts = page.get_by_role('navigation', name='Match sections')
    shortcuts.get_by_role('link', name='Ask', exact=True).click()
    expect(panel).to_be_focused()
    field = panel.get_by_role('textbox', name='Your question')
    submit = panel.get_by_role('button', name='Ask', exact=True)
    expect(submit).to_be_disabled()
    field.fill('a' * 241)
    expect(submit).to_be_disabled()
    panel.get_by_role('button', name='Top scorer', exact=True).click()
    expect(field).to_have_value('Who is the top scorer?')
    expect(field).to_be_focused()
    assert questions == []
    field.fill('  Who is the top scorer?  ')
    submit.click()
    expect(panel.get_by_role('status')).to_have_text('Mehta leads this innings with 24 runs.')
    shortcuts.get_by_role('link', name='Chat', exact=True).click()
    expect(page.get_by_role('region', name='Fan chat')).to_be_focused()
    expect(panel).to_be_hidden()
    page.go_back()
    expect(panel.get_by_role('status')).to_have_text('Mehta leads this innings with 24 runs.')
    field.fill('What is the score?')
    submit.click()
    expect(panel.get_by_role('alert')).to_have_text('Ask the match is temporarily unavailable.')
    expect(panel.get_by_role('status')).to_have_count(0)
    assert questions == ['Who is the top scorer?', 'What is the score?']
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.close()


def test_live_ask(browser, base_url):
    page = browser.new_page()
    page.goto(f'{base_url}/#match-ask', wait_until='domcontentloaded')
    panel = page.get_by_role('region', name='Ask the match')
    panel.get_by_role('textbox', name='Your question').fill('Who is the top scorer?')
    panel.get_by_role('button', name='Ask', exact=True).click()
    expect(panel.get_by_role('status')).to_contain_text(re.compile(r'(leads with|tied on) \d+ runs?'))
    page.close()


if __name__ == '__main__':
    url = os.environ.get('KRIKBUZZ_TEST_URL', 'http://127.0.0.1:5173')
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_ask_ui(browser, url)
        if os.environ.get('KRIKBUZZ_TEST_LIVE') == '1':
            test_live_ask(browser, url)
        browser.close()
    print('Ask the Match browser tests passed.')
