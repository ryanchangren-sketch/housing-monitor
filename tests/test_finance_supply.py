import contextlib
import copy
import io
import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('finance_supply', ROOT / 'scripts/finance_supply.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class FinanceRefreshTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.original = json.loads((ROOT / 'public/finance-supply.json').read_text())
        cls.baseline = module.pick_baseline(cls.original, cls.original)
        cls.now = '2027-01-03T07:30:00+08:00'
        year, month = map(int, max(cls.baseline['mortgage']).split('-'))
        year, month = divmod(year*12+month,12)
        cls.next_month = f'{year:04}-{month+1:02}'

    def test_independent_cbc_success_survives_pip_failure(self):
        rates = copy.deepcopy(self.baseline['mortgage'])
        rates[self.next_month] = [12345, 2.9]
        def fail():
            raise ValueError('來源拒絕查詢')
        funcs = {name:fail for name in module.SOURCES}
        funcs['mortgage'] = lambda:(rates, 'a'*64)
        with contextlib.redirect_stdout(io.StringIO()):
            result = module.refresh(self.baseline,funcs,self.now)
        self.assertEqual(result['mortgage'][self.next_month],[12345,2.9])
        self.assertEqual(result['source_status']['mortgage'],'updated')
        for name in ('construction','use','unsold'):
            self.assertEqual(result[name],self.baseline[name])
            self.assertEqual(result['source_status'][name],'retained')
            self.assertEqual(result['source_updated'][name],self.baseline['source_updated'][name])

    def test_newer_deployed_snapshot_is_not_replaced_on_next_failure(self):
        newer = copy.deepcopy(self.original)
        newer['mortgage'][self.next_month] = [12345,2.9]
        newer['updated'] = self.now
        newest = module.pick_baseline(self.original,newer)
        self.assertEqual(newest['mortgage'][self.next_month],[12345,2.9])
        older = copy.deepcopy(self.original['mortgage'])
        def fail(): raise ValueError('blocked')
        funcs = {n:fail for n in module.SOURCES}
        funcs['mortgage'] = lambda:(older,'b'*64)
        with contextlib.redirect_stdout(io.StringIO()):
            result = module.refresh(newest,funcs,'2027-01-12T07:30:00+08:00')
        self.assertEqual(result['mortgage'][self.next_month],[12345,2.9])
        self.assertEqual(result['source_status']['mortgage'],'retained')

    def test_invalid_deployed_snapshot_is_rejected(self):
        bad = copy.deepcopy(self.original)
        bad['unsold']['values']['全台灣|全區'] += 1
        with self.assertRaises(ValueError):
            module.pick_baseline(self.original,bad)


if __name__ == '__main__': unittest.main()
