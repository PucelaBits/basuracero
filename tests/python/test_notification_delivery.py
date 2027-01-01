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
        if body['kind'] not in ('event','reminder','closure','manual'):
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

    def test_manual_fifo_after_all_automatic_pages(self):
        class Mixed(FakeApi):
            def request(self, route, body=None):
                if route.startswith('candidates?'):
                    self.calls.append((route, body))
                    self.pages += 1
                    if self.pages == 1:
                        return {'now': 8, 'nextCursor': 'next', 'items': [
                            {'subscriptionId': 'later-manual', 'state': 'activa', 'manualEligible': True, 'manualOrder': 1, 'jobs': {'manual': 'pending', 'reminder': 'sent'}},
                            {'subscriptionId': 'event', 'state': 'activa', 'firstNeighborVoteId': 7, 'jobs': {}}]}
                    return {'now': 8, 'nextCursor': None, 'items': [
                        {'subscriptionId': 'first-manual', 'state': 'activa', 'manualEligible': True, 'manualOrder': 0, 'jobs': {'manual': 'pending', 'reminder': 'sent'}},
                        {'subscriptionId': 'closure', 'state': 'solucionada', 'jobs': {}}]}
                return super().request(route, body)
        api = Mixed()
        worker.tick(api, lambda _job: 'accepted')
        self.assertEqual([(obj['subscriptionId'],obj['kind']) for route,obj in api.calls if route=='claim'], [('event','event'),('closure','closure'),('first-manual','manual'),('later-manual','manual')])

    def test_reopened_followup_one_closure_with_exact_round(self):
        class Mixed(FakeApi):
            def request(self, route, body=None):
                if route.startswith('candidates?'):
                    self.calls.append((route, body))
                    common={'state':'solucionada','firstNeighborVoteId':7,'reminderAt':1,'manualEligible':True,'municipalEligible':True,'jobs':{}}
                    return {'now':8,'nextCursor':None,'items':[
                        dict(common,subscriptionId='round2',followupRound=2),
                        dict(common,subscriptionId='round3',followupRound=3,jobs={'closure':'pending'}),
                        dict(common,subscriptionId='already',followupRound=2,jobs={'closure':'sent'}),
                        dict(common,subscriptionId='open',followupRound=2,state='activa'),
                        dict(common,subscriptionId='invalid',followupRound=True),
                        dict(common,subscriptionId='legacy')]}
                return super().request(route,body)
        api=Mixed(); worker.tick(api, lambda _job:'accepted')
        self.assertEqual([body for route,body in api.calls if route=='claim'],[
            {'subscriptionId':'round2','kind':'closure','round':2},
            {'subscriptionId':'round3','kind':'closure','round':3},
            {'subscriptionId':'legacy','kind':'closure'}])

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
