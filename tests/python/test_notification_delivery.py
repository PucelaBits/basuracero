import importlib.util
import pathlib
import unittest
from unittest.mock import patch

PATH = pathlib.Path(__file__).resolve().parents[2] / 'scripts' / 'notification-delivery.py'
SPEC = importlib.util.spec_from_file_location('notification_delivery', PATH)
worker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(worker)


class FakeApi:
    def __init__(self):
        self.calls = []
        self.events = 0
        self.pages = 0

    def request(self, route, body=None):
        self.calls.append((route, body))
        if route == 'ack':
            return {'ok': True}
        if route.startswith('candidates?'):
            self.pages += 1
            return {'now': 8, 'nextCursor': 'next' if self.pages == 1 else None,
                    'items': [{'subscriptionId': f'test-{self.pages}', 'state': 'activa' if self.pages==1 else 'solucionada', 'firstNeighborVoteId': 7, 'reminderAt': 7, 'jobs': {}}]}
        if body['kind'] not in ('event','reminder','closure'):
            raise AssertionError('No initial confirmation delivery is allowed')
        self.events += 1
        return {'job': {'jobId': str(self.events), 'claimId': 'mock', 'kind': body['kind'], 'email': 'fixture@example.invalid', 'subject': 'fixture', 'text': 'fixture'}}


class TransportTest(unittest.TestCase):
    def test_paginates_and_delivers_event_before_reminder_no_initial_verification(self):
        api = FakeApi()
        seen = []
        worker.tick(api, lambda job: seen.append(job['kind']) or 'accepted')
        self.assertEqual(seen, ['event', 'closure'])
        self.assertEqual(api.pages, 2)
        claims = [i for i, (path, _) in enumerate(api.calls) if path == 'claim']
        self.assertEqual(api.calls[claims[0] + 1][0], 'ack')
        self.assertEqual(api.calls[claims[-1] + 1][1]['outcome'], 'accepted')

    def test_exception_is_ambiguous_never_retried_by_transport(self):
        api = FakeApi()
        def fail(_job):
            raise RuntimeError('mock unknown')
        self.assertTrue(worker.deliver(api, {'kind': 'event'}, fail))
        self.assertEqual(api.calls[-1][1]['outcome'], 'unknown')
        self.assertEqual(len(api.calls), 2)

    def test_no_redirect(self):
        self.assertIsNone(worker.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://example.invalid'))


if __name__ == '__main__':
    unittest.main()
