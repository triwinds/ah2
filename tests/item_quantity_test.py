import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import cv2
import numpy as np

from imgreco import item
from imgreco.ppocr_utils import PPOcrONNXOutput
from util import cvimage


class ItemQuantityTest(unittest.TestCase):
    def setUp(self):
        self.image = cvimage.open(
            Path(__file__).parent / 'fixtures' / 'item_quantity_4_1_wan.png'
        ).convert('BGR')
        self.log_patch = patch.object(item, 'get_logger', return_value=MagicMock())
        self.log_patch.start()
        self.addCleanup(self.log_patch.stop)

    def output(self, text=None, score=0.99):
        if text is None:
            return PPOcrONNXOutput()
        return PPOcrONNXOutput(txts=[text], scores=[score])

    def test_parse_valid_quantities(self):
        for text, expected in [('0', 0), ('40', 40), ('4.1万', 41000),
                               ('1.6 万', 16000), (' .5万\t', 5000)]:
            with self.subTest(text=text):
                self.assertEqual(item._parse_qty_text(text), expected)

    def test_invalid_quantities_are_unknown(self):
        for text in [None, '', ' ', '万', '.', '.万', '1..6万', '1万万',
                     'nan', 'inf', '-1', 'unknown', '9' * 400]:
            with self.subTest(text=text):
                self.assertIsNone(item._parse_qty_text(text))

    def test_preprocessing_keeps_decimal_point_and_all_digits(self):
        processed = item.preprocess(self.image.array)
        self.assertTrue(np.any(processed[16:19, 17:20]))  # 小数点
        self.assertTrue(np.any(processed[3:19, 3:14]))  # 4
        self.assertTrue(np.any(processed[3:19, 24:33]))  # 1
        cropped = item.crop_to_min_bounding_rect(processed)
        self.assertGreater(cropped.shape[1], 50)

    def test_retry_preserves_entire_quantity_image(self):
        with patch.object(item, 'ocr_engine', side_effect=[
            self.output('4.1万 ', 0.90729), self.output('4.1万', 0.99988),
        ]) as engine:
            self.assertEqual(item.do_num_ocr(self.image), 41000)
        retry_image = engine.call_args_list[1].args[0]
        self.assertGreater(retry_image.shape[1], 50)
        gray = cv2.cvtColor(retry_image, cv2.COLOR_BGR2GRAY)
        contours, _ = cv2.findContours(gray, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        self.assertEqual(len(contours), 4)  # 4、小数点、1、万

    def test_invalid_retry_keeps_valid_original_quantity(self):
        for retry in [self.output('万', 0.92391), self.output(), self.output('99', 0.4)]:
            with self.subTest(retry=retry.txts), patch.object(
                item, 'ocr_engine', side_effect=[self.output('4.1万', 0.9), retry]
            ):
                self.assertEqual(item.do_num_ocr(self.image), 41000)

    def test_invalid_high_confidence_result_is_retried(self):
        with patch.object(item, 'ocr_engine', side_effect=[
            self.output('万', 0.99), self.output('4.1万'),
        ]) as engine:
            self.assertEqual(item.do_num_ocr(self.image), 41000)
            self.assertEqual(engine.call_count, 2)

    def test_unrecognized_quantity_returns_none(self):
        with patch.object(item, 'ocr_engine', return_value=self.output('万', 0.99)):
            self.assertIsNone(item.do_num_ocr(self.image))

    def test_blank_image_returns_none_without_crop_error(self):
        blank = cvimage.fromarray(np.zeros((22, 66), dtype=np.uint8))
        with patch.object(item, 'ocr_engine', return_value=self.output()) as engine:
            self.assertIsNone(item.do_num_ocr(blank))
            engine.assert_called_once()

    def test_high_confidence_quantity_needs_no_retry(self):
        with patch.object(item, 'ocr_engine', return_value=self.output('40')) as engine:
            self.assertEqual(item.do_num_ocr(self.image), 40)
            engine.assert_called_once()

    def test_chip_stack_zero_is_unknown(self):
        scene = cvimage.open(Path(__file__).parent / 'fixtures' / 'item_quantity_guard_chip_pack_3.png')
        for chip_id in ['3211', '3212', '3242', '3282']:
            with self.subTest(chip_id=chip_id), patch.object(item, 'do_num_ocr', return_value=0):
                self.assertIsNone(item.get_quantity(scene, chip_id))

    def test_guard_chip_pack_quantity_ignores_icon_highlights(self):
        scene = cvimage.open(Path(__file__).parent / 'fixtures' / 'item_quantity_guard_chip_pack_3.png')
        self.assertEqual(item.get_quantity(scene, '3222'), 3)


if __name__ == '__main__':
    unittest.main()
