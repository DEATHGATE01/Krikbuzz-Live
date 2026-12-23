import os
import re

from playwright.sync_api import expect, sync_playwright


def test_match_preview(browser, base_url):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page_errors = []
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.goto(f"{base_url}/?preview=1", wait_until="networkidle")

    board = page.get_by_role("region", name="Scoreboard")
    history = page.get_by_role("list", name="Delivery history")
    next_ball = page.get_by_role("button", name="Next ball")
    expect(board.get_by_text("19/1")).to_be_visible()
    expect(board.get_by_text("1.3 / 20")).to_be_visible()
    expect(board.get_by_text("12.67")).to_be_visible()
    expect(history.get_by_role("listitem")).to_have_count(10)

    next_ball.click()
    expect(board.get_by_text("20/1")).to_be_visible()
    expect(board.get_by_text("1.3 / 20")).to_be_visible()
    expect(history.get_by_role("listitem").first).to_contain_text("oversteps")

    page.get_by_role("button", name="Go offline").click()
    expect(page.get_by_text("Preview offline")).to_be_visible()
    next_ball.click()
    next_ball.click()
    next_ball.click()
    expect(board.get_by_text("20/1")).to_be_visible()
    expect(history.get_by_role("listitem")).to_have_count(11)

    page.get_by_role("button", name="Reconnect").click()
    expect(page.get_by_text("Caught up on 3 deliveries.")).to_be_visible()
    expect(board.get_by_text("27/2")).to_be_visible()
    expect(board.get_by_text("2.0 / 20")).to_be_visible()
    expect(history.get_by_role("listitem")).to_have_count(14)
    sequences = history.get_by_role("listitem").evaluate_all(
        "items => items.map(item => Number(item.dataset.seq))"
    )
    assert sequences == list(range(14, 0, -1))

    next_ball.click()
    next_ball.click()
    expect(next_ball).to_be_disabled()
    expect(page.get_by_text("End of sample deliveries.", exact=False)).to_be_visible()

    page.get_by_role("button", name="Reset").click()
    expect(board.get_by_text("19/1")).to_be_visible()
    page.clock.install()
    page.get_by_role("button", name="Play preview").click()
    page.clock.run_for(2000)
    expect(board.get_by_text("20/1")).to_be_visible()
    page.get_by_role("button", name="Pause playback").click()
    page.clock.run_for(3000)
    expect(board.get_by_text("20/1")).to_be_visible()
    assert page_errors == [], page_errors
    page.close()


def test_mobile_preview(browser, base_url):
    page = browser.new_page(viewport={"width": 360, "height": 800}, is_mobile=True, has_touch=True)
    page.goto(f"{base_url}/?preview=1", wait_until="networkidle")
    expect(page.get_by_role("heading", name="Mumbai vs Bengaluru")).to_be_visible()
    expect(page.get_by_role("heading", name="Scoreboard")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.keyboard.press("Tab")
    expect(page.get_by_role("link", name="Live match")).to_be_focused()
    page.keyboard.press("Tab")
    expect(page.get_by_role("button", name="Play preview")).to_be_focused()
    page.close()


def test_live_tabs(browser, base_url):
    pages = [browser.new_page(), browser.new_page()]
    for page in pages:
        page.goto(base_url, wait_until="domcontentloaded")
        expect(page.get_by_role("region", name="Scoreboard").get_by_role("status")).to_have_text("Live")

    first_sequence = int(pages[0].locator("[data-seq]").first.get_attribute("data-seq"))
    second_sequence = int(pages[1].locator("[data-seq]").first.get_attribute("data-seq"))
    next_sequence = max(first_sequence, second_sequence) + 1
    for page in pages:
        expect(page.locator(f'[data-seq="{next_sequence}"]')).to_be_visible(timeout=17000)
        page.close()


def test_reconnect_backoff(browser, base_url):
    page = browser.new_page()
    attempts = []

    def connect(socket):
        attempts.append(socket)
        if len(attempts) <= 2:
            socket.close()

    page.route('**/api/matches', lambda route: route.fulfill(json={'matches': [{'id': 'demo'}]}))
    page.route(re.compile(r'/api/matches/demo/balls\?'), lambda route: route.fulfill(json={'balls': []}))
    page.route_web_socket(re.compile(r'/ws\?'), connect)
    page.clock.install()
    page.clock.pause_at(page.evaluate('Date.now() + 1000'))
    page.goto(base_url, wait_until='domcontentloaded')
    status = page.get_by_role('region', name='Scoreboard').get_by_role('status')
    expect(status).to_have_text('Reconnecting…')
    assert len(attempts) == 1
    page.clock.run_for(1000)
    # Let the second failed handshake reach the page before advancing its timer.
    page.evaluate('Promise.resolve()')
    assert len(attempts) == 2
    page.clock.run_for(1100)
    assert len(attempts) == 2
    page.clock.run_for(900)
    expect(status).to_have_text('Live')
    assert len(attempts) == 3
    page.close()


if __name__ == "__main__":
    url = os.environ.get("KRIKBUZZ_TEST_URL", "http://127.0.0.1:5173")
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch()
        test_match_preview(chromium, url)
        test_mobile_preview(chromium, url)
        test_reconnect_backoff(chromium, url)
        if os.environ.get("KRIKBUZZ_TEST_LIVE") == "1":
            test_live_tabs(chromium, url)
            print("Two browser tabs received the same live delivery.")
        chromium.close()
    print("Desktop and mobile match preview tests passed.")
