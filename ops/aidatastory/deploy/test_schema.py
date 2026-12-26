import unittest
from unittest.mock import patch

import schema

PLAN = {'version': 22, 'table': 'ads_ext_notes',
        'columns': [{'name': 'label', 'type': 'text'}], 'indexes': [['label']]}
LEDGER = {f'{i:03}-lab.sql': 'a' * 64 for i in range(1, 22) if i != 9}
NONCE = 'c' * 32


class SchemaTest(unittest.TestCase):
    def test_fixed_template(self):
        name, sql = schema.render(PLAN)
        self.assertEqual(name, '022-ads-ext-notes.sql')
        self.assertEqual(sql, b'''BEGIN;
CREATE TABLE "ads_ext_notes" ("id" uuid PRIMARY KEY, "label" text);
CREATE INDEX "ads_ext_notes_idx0" ON "ads_ext_notes" ("label");
INSERT INTO ads_schema_migrations(filename) VALUES ('022-ads-ext-notes.sql');
COMMIT;
''')
        self.assertEqual(schema.render(dict(reversed(list(PLAN.items())))), (name, sql))

    def test_closed_shape(self):
        for delta in [
            {'version': True}, {'version': 22.0}, {'version': 21}, {'version': 1000},
            {'table': 'users'}, {'table': 'ads_ext_test;'}, {'table': 'ads_ext_a.b'},
            {'table': 'ads_ext_x\n'}, {'sql': ''}, {'script': ''}, {'grant': 'DELETE'},
            {'columns': []}, {'columns': PLAN['columns'] * 2},
            {'columns': [{'name': 'label', 'type': 'text', 'default': 'now()'}]},
            {'columns': [{'name': 'id', 'type': 'uuid'}]},
            {'columns': [{'name': 'xmin', 'type': 'text'}]},
            {'columns': [{'name': 'n', 'type': 'text unique'}]},
            {'indexes': [['lower(label)']]}, {'indexes': [['id']]}, {'indexes': [['other']]},
            {'indexes': [['label', 'label']]}, {'indexes': [['label'], ['label']]},
            {'indexes': [['label']] * 5}, {'indexes': [{'where': 'true'}]},
        ]:
            with self.subTest(delta=delta), self.assertRaises(ValueError):
                schema.render({**PLAN, **delta})

    def test_gaps_digests_and_nonce(self):
        for ledger in [dict(list(LEDGER.items())[1:]), {**LEDGER, '009-old.sql': 'a' * 64},
                       {**LEDGER, '001-lab.sql': 'b'}, {**LEDGER, '021-copy.sql': 'a' * 64}]:
            with self.assertRaises(ValueError):
                schema.run('check', PLAN, ledger, NONCE)
        with self.assertRaises(ValueError):
            schema.run('check', PLAN, LEDGER, '../')
        with self.assertRaises(ValueError):
            schema.run('rollback', PLAN, LEDGER, NONCE)

    def test_check_never_dumps_or_writes(self):
        with patch.object(schema, '_config', return_value=('lab', 'ads_app', '/usr/bin')), \
                patch.object(schema, 'probe', return_value='before'), \
                patch.object(schema, '_preflight'), patch.object(schema, '_backup') as backup, \
                patch.object(schema, '_record') as record:
            schema.run('check', PLAN, LEDGER, NONCE)
            backup.assert_not_called()
            record.assert_not_called()
