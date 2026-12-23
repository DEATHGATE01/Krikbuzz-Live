import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def check_headers(response):
    headers = response.headers
    assert headers['x-content-type-options'] == 'nosniff'
    assert headers['x-frame-options'] == 'DENY'
    assert headers['referrer-policy'] == 'same-origin'
    assert 'x-powered-by' not in headers
    directives = dict(rule.strip().split(' ', 1) for rule in headers['content-security-policy'].split(';'))
    assert directives["default-src"] == "'none'"
    assert directives["script-src"] == "'self'"
    assert directives["style-src"] == "'self'"
    assert directives["style-src-attr"] == "'none'"
    assert directives["frame-ancestors"] == "'none'"
    assert directives["base-uri"] == "'none'"
    assert directives["form-action"] == "'self'"
    return directives


def test_headers(browser, base_url):
    page = browser.new_page(base_url=base_url)
    page.add_init_script("""
      window.policyViolations = []
      document.addEventListener('securitypolicyviolation', event => {
        window.policyViolations.push([event.effectiveDirective, event.blockedURI])
      })
    """)
    document = page.goto(base_url, wait_until='domcontentloaded')
    authority = urlsplit(base_url).netloc
    assert document.status == 200
    assert check_headers(document)['connect-src'] == f"'self' ws://{authority}/ws"
    assert 'strict-transport-security' not in document.headers
    expect(page.get_by_role('region', name='Scoreboard').get_by_role('status')).to_have_text('Live')
    assert page.evaluate("document.fonts.ready.then(fonts => [...fonts].some(font => font.status === 'loaded'))")
    script = page.locator('script[type="module"][src]').first.get_attribute('src')
    asset = page.request.get(script)
    assert asset.status == 200
    check_headers(asset)
    assert page.evaluate('window.policyViolations') == []

    unknown = page.request.get('/api/not-a-route')
    assert unknown.status == 404
    check_headers(unknown)
    forwarded = page.request.get('/api/health', headers={'X-Forwarded-Proto': 'https'})
    assert forwarded.status == 200
    assert forwarded.headers['strict-transport-security'] == 'max-age=31536000'
    assert check_headers(forwarded)['connect-src'] == f"'self' wss://{authority}/ws"
    page.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_headers(browser, os.environ['KRIKBUZZ_TEST_URL'])
        browser.close()
    print('Browser headers passed for the live page, assets, API errors, and trusted HTTPS forwarding.')
