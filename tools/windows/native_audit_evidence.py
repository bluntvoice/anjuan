"""Validate one native sign-in and sign-out against the database audit and session state."""
import unittest


def verify_native_login(records, accounts, active_sessions, allowed_roles):
    if active_sessions != 0:
        raise ValueError('An active session remained after shutdown')
    roles = {account['id']: account['role_key'] for account in accounts if account['active']}
    last_id = 0
    actor = None
    signed_out = False
    rejected = 0
    for event in records:
        event_id = event['id']
        if type(event_id) is not int or event_id <= last_id:
            raise ValueError('Identity audit records are missing their original order')
        last_id = event_id
        action = event['action']
        target = event['target_user_id']
        if action == 'identity.login-fail' and actor is None and target is None:
            rejected += 1
        elif action == 'identity.login' and actor is None and roles.get(target) in allowed_roles:
            actor = target
        elif action == 'identity.logout' and actor is not None and target == actor and not signed_out:
            signed_out = True
        else:
            raise ValueError('Unexpected action or account in the identity audit')
    if not signed_out:
        raise ValueError('Missing a verified sign-in and explicit sign-out')
    return {'role': roles[actor], 'rejectedLoginAttempts': rejected, 'sessionRevoked': True}


class NativeLoginTests(unittest.TestCase):
    accounts = [{'id': 'eligible', 'role_key': 'admin', 'active': 1},
                {'id': 'disabled', 'role_key': 'admin', 'active': 0},
                {'id': 'viewer', 'role_key': 'viewer', 'active': 1}]

    def check(self, events, remaining=0):
        rows = [{'id': i, 'action': 'identity.' + name, 'target_user_id': actor}
                for i, (name, actor) in enumerate(events, 1)]
        return verify_native_login(rows, self.accounts, remaining, {'admin', 'editor'})

    def test_clean_login(self):
        self.assertEqual(self.check([('login', 'eligible'), ('logout', 'eligible')]),
                         {'role': 'admin', 'rejectedLoginAttempts': 0, 'sessionRevoked': True})

    def test_rejected_login_followed_by_correct_login_and_logout(self):
        self.assertEqual(self.check([('login-fail', None), ('login', 'eligible'), ('logout', 'eligible')]),
                         {'role': 'admin', 'rejectedLoginAttempts': 1, 'sessionRevoked': True})

    def test_refuses_invalid_audit_or_session_sequences(self):
        for events, remaining in [
            ([('login-fail', 'eligible'), ('login', 'eligible'), ('logout', 'eligible')], 0),
            ([('login', 'disabled'), ('logout', 'disabled')], 0),
            ([('login', 'viewer'), ('logout', 'viewer')], 0),
            ([('login', 'eligible'), ('logout', 'viewer')], 0),
            ([('login', 'eligible'), ('login-fail', None), ('logout', 'eligible')], 0),
            ([('login', 'eligible'), ('logout', 'eligible'), ('change-password', 'eligible')], 0),
            ([('login', 'eligible')], 0),
            ([('login', 'eligible'), ('logout', 'eligible')], 1),
        ]:
            with self.subTest(events=events, remaining=remaining), self.assertRaises(ValueError):
                self.check(events, remaining)


if __name__ == '__main__':
    unittest.main()
