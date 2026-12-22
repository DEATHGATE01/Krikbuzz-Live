from hashlib import sha256
import json
import os
from pathlib import Path


def email_code(email):
    name = sha256(email.lower().encode()).hexdigest()
    outbox = Path(os.environ['KRIKBUZZ_TEST_MAIL'])
    return json.loads((outbox / f'{name}.json').read_text(encoding='utf-8'))['code']
