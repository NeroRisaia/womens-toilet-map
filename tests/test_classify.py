"""tools/build_data.py の classify（表示する/しない・男女の区分）の確認。

    python -I tests/test_classify.py
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
from build_data import F_FEMALE, F_UNISEX, F_UNKNOWN, classify  # noqa: E402

CASES = [
    ({"female": "yes"}, F_FEMALE),
    ({"unisex": "yes"}, F_UNISEX),
    ({"female": "yes", "unisex": "yes", "male": "yes"}, F_FEMALE | F_UNISEX),
    ({"female": "yes", "male": "yes"}, F_FEMALE),
    ({"female": "no", "male": "yes"}, None),              # 男性専用 → 出さない
    ({"female": "no"}, None),                             # 男性専用 → 出さない
    ({"female": "no", "unisex": "no"}, None),
    ({"female": "no", "unisex": "yes"}, F_UNISEX),        # 女性用は無いが男女共用 → 出す
    ({}, F_UNKNOWN),                                      # タグなし → 未確認として出す
    ({"male": "yes"}, F_UNKNOWN),                         # female の記載なし → 未確認
    ({"female": "yes", "access": "private"}, None),       # 一般の人は使えない
    ({"access": "no"}, None),
    ({"female": "yes", "access": "customers"}, F_FEMALE),
    ({"male": "only", "access": "customers"}, None),      # 男性専用 → 出さない
    ({"female": "only"}, F_FEMALE),
    ({"unisex": "female"}, F_FEMALE),
    ({"male": "only", "unisex": "yes"}, F_UNISEX),
]
bad = 0
for tags, want in CASES:
    got = classify(tags)
    ok = got == want
    bad += not ok
    print(("OK  " if ok else "NG  ") + f"{tags} -> {got} (期待 {want})")
print(f"{len(CASES) - bad}/{len(CASES)} 合格")
sys.exit(1 if bad else 0)
