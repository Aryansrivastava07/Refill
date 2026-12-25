from datetime import datetime
from unittest import TestCase
from unittest.mock import MagicMock, Mock

from worker.db import WorkerDB


class IngestionTimeTest(TestCase):
    def test_retried_reel_keeps_original_task_time(self):
        received = datetime(2026, 12, 25, 5, 30)
        db = WorkerDB()
        db.connection = MagicMock()
        cursor = db.connection.return_value.__enter__.return_value.cursor.return_value.__enter__.return_value
        cursor.fetchone.side_effect = [(received,), ("lead",)]
        task = {"id": "task", "user_id": "user", "attempts": 2}

        db.save_ingestion_result(task, Mock(embedding=None), 80, "Matched", {})

        select, insert, *_ = cursor.execute.call_args_list
        self.assertIn('SELECT "createdAt" FROM "IngestionTask"', select.args[0])
        sql, params = insert.args
        self.assertEqual(sql.count("%s"), len(params))
        self.assertEqual(params[-1], received)
        self.assertNotIn('"createdAt"', sql.split("DO UPDATE SET")[1])
