"""Checks snow_solver.py against the answers of src/solver.js and against brute force.

Run with: python -m unittest discover -s tests -p "test_*.py"
"""

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import snow_solver as solver  # noqa: E402

FIXTURES = json.loads((ROOT / 'tests' / 'fixtures.json').read_text(encoding='utf-8'))
BOOKS = {goal: solver.load_book(goal) for goal in solver.GOALS}


class SameAnswersAsJavaScript(unittest.TestCase):
    def test_probabilities(self):
        for f in FIXTURES:
            with self.subTest(f['name']):
                p = solver.Position(f['cells'])
                self.assertEqual((p.status, p.layouts, p.case_count), (f['status'], f['layouts'], f['caseCounts']))
                reds = f['redPlacements']
                self.assertEqual(solver.red_placements(f['cells']), reds['any'])
                self.assertEqual(solver.red_placements(f['cells'], 5), reds['five'])
                self.assertEqual(solver.red_placements(f['cells'], 7), reds['seven'])

    def test_recommendations(self):
        for f in FIXTURES:
            for key, expected in f['best'].items():
                with self.subTest(f['name'], goal=key):
                    goal = key.replace('NoBook', '')
                    best = solver.recommend(f['cells'], goal, None if key.endswith('NoBook') else BOOKS[goal])
                    if expected is None:
                        self.assertIsNone(best)
                        continue
                    self.assertEqual((best['cell'], best['source'], best['worst']),
                                     (expected['cell'], expected['source'], expected['worst']))
                    self.assertAlmostEqual(best['mean'], expected['mean'], places=9)
                    self.assertAlmostEqual(best['in_limit'], expected['inLimit'], places=9)


class Basics(unittest.TestCase):
    def test_case_counts_by_brute_force(self):
        for f in FIXTURES:
            if f['status'] == 'conflict':
                continue
            counts = [0] * solver.CELLS
            for layout in solver.LAYOUTS:
                fits = all(
                    (c in layout) == (solver.item_of(code) == solver.CASE)
                    and any(n in layout for n in solver.NEIGHBOURS[c]) == (solver.border_of(code) == solver.ORANGE_BORDER)
                    for c, code in enumerate(f['cells']) if code)
                if fits:
                    for c in layout:
                        counts[c] += 1
            self.assertEqual(counts, f['caseCounts'], f['name'])

    def test_works_without_the_book_file(self):
        self.assertIsNone(solver.load_book('mean', Path('no-such-file.js')))


if __name__ == '__main__':
    unittest.main()
