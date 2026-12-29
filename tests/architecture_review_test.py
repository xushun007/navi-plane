import runpy
import unittest


review = runpy.run_path("scripts/architecture-review.py")


class ReviewTest(unittest.TestCase):
    def test_codex_review_is_separate_and_idempotent(self):
        doc = "## Codex 每日架构评审\n\n## 每日架构评估\n\n"
        def record(text, status, report):
            return review["record_codex"](text, "2026-12-29", "a"*40, 1,
                                           "demo/project", status, report)

        report = "结论 — 核对调度\n证据 — apps/test.ts:10\n风险 — P2\n行动 — 检查" + "示例"*50
        self.assertEqual(record(doc, "failure", report), doc)
        with self.assertRaises(ValueError):
            record(doc, "success", "检查通过")
        saved = record(doc, "success", report + "\n<!-- /review -->")
        self.assertNotIn("<!-- /review -->", saved)
        self.assertIn("apps/test.ts:10", saved)
        self.assertEqual(record(saved, "success", report), saved)
        checks = review["render"](saved, "2026-12-29", "a"*40, 2, "demo/project", "b"*40, [], {})
        self.assertIn("apps/test.ts:10", checks)
        self.assertEqual(checks.count("<!-- codex-review:"), 1)

    def test_daily_history(self):
        doc = "## 每日架构评估\n\n说明\n"
        def record(text, day, results):
            return review["render"](text, day, "b"*40, 8, "demo/project", "a"*40,
                                    ["packages/protocol/src/public.ts"], results)

        passed = {key: "success" for key in review["CHECKS"]}
        once = record(doc, "2026-12-27", passed)
        self.assertIn("协议兼容性", once)
        failed = record(once, "2026-12-28", {"BUILD": "failure"})
        self.assertIn("构建 失败", failed)
        self.assertIn("未执行", failed)
        updated = record(failed, "2026-12-28", passed)
        self.assertEqual(updated, record(updated, "2026-12-28", passed))
        self.assertNotIn("构建 失败", updated)
        self.assertEqual(updated.count("<!-- review:"), 2)
        self.assertTrue(updated.endswith("说明\n"))
        with self.assertRaises(ValueError):
            record("", "2026-12-29", passed)


if __name__ == "__main__":
    unittest.main()
