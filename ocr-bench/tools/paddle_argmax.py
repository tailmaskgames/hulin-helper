# 在 PP-OCRv6 rec 模型最後加上「擋簡體字 → 每個時間步取最大類別與機率」，
# 輸出從 [1, T, 18710] 的機率表變成 [1, T] 的類別編號＋[1, T] 的機率（顯示卡不用傳回整張機率表）
import json, sys, numpy as np, onnx
from onnx import helper, TensorProto, numpy_helper

src, dict_path, s2t_path, dst = sys.argv[1:5]
m = onnx.load(src)
g = m.graph
out = g.output[0]
C = out.type.tensor_type.shape.dim[2].dim_value
chars = json.load(open(dict_path, encoding='utf-8'))
ban = json.load(open(s2t_path, encoding='utf-8'))['map']
assert C == len(chars) + 2, (C, len(chars))
bias = np.zeros(C, np.float32)
n = 0
for i, c in enumerate(chars):
    if c in ban: bias[i + 1] = -2.0; n += 1   # 機率在 0～1，減 2 就永遠不會是最大
print('banned classes', n)

g.initializer.append(numpy_helper.from_array(bias, 'hulin_ban_bias'))
g.node.extend([
    helper.make_node('Add', [out.name, 'hulin_ban_bias'], ['hulin_biased']),
    helper.make_node('ArgMax', ['hulin_biased'], ['hulin_idx'], axis=2, keepdims=0),
    helper.make_node('ReduceMax', ['hulin_biased'], ['hulin_prob'], axes=[2], keepdims=0),
])
dims = [d.dim_value or d.dim_param for d in out.type.tensor_type.shape.dim[:2]]
del g.output[:]
g.output.extend([
    helper.make_tensor_value_info('hulin_idx', TensorProto.INT64, dims),
    helper.make_tensor_value_info('hulin_prob', TensorProto.FLOAT, dims),
])
onnx.checker.check_model(m)
onnx.save(m, dst)
print('saved', dst)
