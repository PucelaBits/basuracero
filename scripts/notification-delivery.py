#!/usr/bin/env python3
"""Optional transport-only worker. Basura Cero owns consent, eligibility and idempotence."""
import argparse
import json
import os
import smtplib
import ssl
import time
import urllib.request
from email.message import EmailMessage


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None  # Never forward a worker token to a redirected destination.


class Api:
    def __init__(self):
        self.base = os.environ['BC_NOTIFICATIONS_URL'].rstrip('/')
        self.token = os.environ['NOTIFICATIONS_WORKER_TOKEN']
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def request(self, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + '/' + path, data=data, headers={
            'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'})
        with self.opener.open(req, timeout=10) as response:
            return json.load(response)


def send(job):
    """Only definite pre-delivery failures can retry. No SMTP exceptions/payloads are logged."""
    host = os.environ['NOTIFICATIONS_SMTP_HOST']
    mode = os.environ.get('NOTIFICATIONS_SMTP_MODE', 'starttls')
    port = int(os.environ.get('NOTIFICATIONS_SMTP_PORT', 465 if mode == 'tls' else 587))
    if mode not in ('tls', 'starttls'):
        raise ValueError('SMTP must use TLS or STARTTLS')
    msg = EmailMessage()
    msg['From'] = os.environ['NOTIFICATIONS_SMTP_FROM']
    msg['To'] = job['email']
    msg['Subject'] = job['subject']
    msg.set_content(job['text'])
    if job.get('html'):
        msg.add_alternative(job['html'], subtype='html')
    server = None
    submitting = False
    try:
        context = ssl.create_default_context()
        server = smtplib.SMTP_SSL(host, port, timeout=20, context=context) if mode == 'tls' else smtplib.SMTP(host, port, timeout=20)
        if mode == 'starttls':
            server.starttls(context=context)
        if os.environ.get('NOTIFICATIONS_SMTP_USER'):
            server.login(os.environ['NOTIFICATIONS_SMTP_USER'], os.environ['NOTIFICATIONS_SMTP_PASSWORD'])
        submitting = True
        refused = server.send_message(msg)
        # Exactly one recipient. An empty map means accepted, not final inbox delivery.
        return 'not_accepted' if refused else 'accepted'
    except (smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused, smtplib.SMTPAuthenticationError):
        return 'not_accepted'
    except (smtplib.SMTPException, OSError):
        return 'unknown' if submitting else 'not_accepted'
    finally:
        if server:
            try:
                server.close()
            except OSError:
                pass


def deliver(api, request, transport=send):
    job = api.request('claim', request).get('job')
    if not job:
        return False
    try:
        outcome = transport(job)
    except Exception:
        # Fail closed. The transport may have submitted a message before raising.
        outcome = 'unknown'
    result = api.request('ack', {'jobId': job['jobId'], 'claimId': job['claimId'], 'outcome': outcome})
    if result.get('ok') is not True:
        raise RuntimeError('Acknowledgement rejected')
    return True


def tick(api, transport=send):
    cursor = ''
    delivered = 0
    manual_ids = []
    municipal_ids = []
    completed_pages = False
    # Bounded page work. Completed reminders/observations are not polled for as long as the incident exists.
    for _ in range(128):
        result = api.request('candidates?limit=50&after=' + cursor)
        for item in result.get('items', []):
            if delivered >= 20:
                return
            if item.get('ownerClosed'):
                continue
            jobs = item.get('jobs', {})
            if 'followupRound' in item:
                round_number = item['followupRound']
                if type(round_number) is int and round_number >= 2 and item.get('state') == 'solucionada' and jobs.get('closure') in (None, 'pending'):
                    if deliver(api, {'subscriptionId': item['subscriptionId'], 'kind': 'closure', 'round': round_number}, transport):
                        delivered += 1
                continue  # never restart ordinary reminders for a reopened contact
            municipal = item.get('state') == 'activa' and item.get('municipalEligible') is True and jobs.get('municipal') in (None, 'pending')
            if item.get('manualEligible') is True and jobs.get('manual') == 'pending' and not municipal:
                manual_ids.append((item.get('manualOrder', 250), item['subscriptionId']))
            if item.get('state') == 'solucionada':
                if jobs.get('closure') in (None, 'pending') and deliver(api, {'subscriptionId': item['subscriptionId'], 'kind': 'closure'}, transport):
                    delivered += 1
                continue
            event = item.get('state') == 'activa' and item.get('firstNeighborVoteId')
            if event and jobs.get('event') in (None, 'pending'):
                if deliver(api, {'subscriptionId': item['subscriptionId'], 'kind': 'event', 'eventId': item.get('firstNeighborVoteId')}, transport):
                    delivered += 1
                    continue
                # An optional municipal message must not compete with an eligible event.
                municipal = False
            if item.get('state') == 'activa' and item.get('reminderAt', float('inf')) <= result['now'] and jobs.get('reminder') in (None, 'pending'):
                if deliver(api, {'subscriptionId': item['subscriptionId'], 'kind': 'reminder'}, transport):
                    delivered += 1
                municipal = False
            if municipal:
                municipal_ids.append(item['subscriptionId'])
        next_cursor = result.get('nextCursor')
        if not next_cursor:
            completed_pages = True
            break
        if next_cursor == cursor:
            break
        cursor = next_cursor
    # The API determines FIFO and quotas; automatic notices on all pages precede manual work.
    if not completed_pages:
        return
    for sub_id in dict.fromkeys(municipal_ids):
        if delivered >= 20:
            return
        if deliver(api, {'subscriptionId': sub_id, 'kind': 'municipal'}, transport):
            delivered += 1
    for _, sub_id in sorted(set(manual_ids)):
        if delivered >= 20:
            return
        if deliver(api, {'subscriptionId': sub_id, 'kind': 'manual'}, transport):
            delivered += 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--loop', action='store_true', help='poll every minute')
    args = parser.parse_args()
    api = Api()
    while True:
        try:
            tick(api)
        except Exception:
            # Never include arbitrary error text, recipient addresses, links or credentials in logs.
            print('Notification delivery unavailable; check transport/core health.', flush=True)
            if not args.loop:
                raise SystemExit(1)
        if not args.loop:
            break
        time.sleep(60)


if __name__ == '__main__':
    main()
