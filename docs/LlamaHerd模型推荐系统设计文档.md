# 本地模型启动器：小白用户模型推荐系统设计文档

**版本**：v1.0  
**日期**：2026-12-21  
**模块定位**：纯决策模块。输入硬件信息，输出默认模型、可选模型、降档链与提示文案；不探测硬件、不下载、不启动进程、不检测 GPU 后端。

---

## 1. 目标与非目标

**目标**

1. 面向小白用户，每个硬件档位只给 **1 个默认模型**，最多 **1 个可选模型**。
2. 有独显按显存分档；无独显按内存分档，CPU 仅作辅助降档条件。
3. 默认模型必须“装得下、跑得动、不报错”；不做精确量化计算。
4. 硬件确实无法运行时，返回 `no_model` 和“感谢下载”文案。
5. 推荐系统可被启动器调用做加载前校验，并按降档链返回第一个可加载模型。

**非目标**

- 不做硬件探测；依赖已有硬件信息模块。
- 不做下载地址、校验值、启动参数管理；由资源/启动模块维护。
- 不开放模型列表让用户自由挑选。
- 不默认启用长上下文；统一默认 **4096**。
- 不推荐清单外模型。

---

## 2. 依赖与输入

推荐系统依赖硬件信息模块输出以下最小字段：

```json
{
  "has_dedicated_gpu": true,
  "vram_total_gb": 12,
  "vram_free_gb": 10.5,
  "ram_total_gb": 16,
  "ram_available_gb": 9.2,
  "cpu_tier": "normal"
}
```

约定：

- 独显判定：`has_dedicated_gpu = true` 且 `vram_total_gb >= 4`；否则走 CPU 路线。
- 显存档位用 `vram_total_gb` 初分档，加载前校验用 `vram_free_gb`。
- 内存档位用 `ram_total_gb` 初分档，加载前校验用 `ram_available_gb`。
- `cpu_tier` 可选：`normal` / `low`。`low` 时 CPU 路线默认降一档；无法检测时按 `normal`。
- 字段缺失时使用保守默认：`vram_free_gb = vram_total_gb`，`ram_available_gb = ram_total_gb * 0.7`。

---

## 3. 模型清单

所有模型默认 **Q4_K_M**、默认上下文 **4096**。体积为近似值，由资源模块的 `model_catalog` 固定。

| 模型键          | 显示名          | 架构  | 激活参数 | 近似体积 | 角色                         |
| --------------- | --------------- | ----- | -------- | -------- | ---------------------------- |
| `qwen3-1.7b`    | Qwen3 1.7B      | dense | 1.7B     | ~1.3GB   | 极低配默认/兜底              |
| `phi4-mini`     | Phi-4-mini 3.8B | dense | 3.8B     | ~2.3GB   | 8GB 内存可选，质量更好但较慢 |
| `qwen3-4b`      | Qwen3 4B        | dense | 4B       | ~2.5GB   | **入门默认锚点**             |
| `qwen3-8b`      | Qwen3 8B        | dense | 8B       | ~5.0GB   | 主流甜点                     |
| `qwen3-14b`     | Qwen3 14B       | dense | 14B      | ~9.0GB   | 质量跃升                     |
| `qwen3-30b-a3b` | Qwen3 30B-A3B   | MoE   | ~3B      | ~18.6GB  | 可选特例，不默认             |
| `qwen3-32b`     | Qwen3 32B       | dense | 32B      | ~19.8GB  | 独显天花板                   |

原则：每个档位只有一个默认；可选模型必须在界面标注“速度较慢”或“占内存较多”。`qwen3-30b-a3b` 是 MoE 特例，不进入主降档链。

---

## 4. 推荐档位表

### 4.1 独显路线

| 显存总量 | 默认模型    | 可选模型        | 条件/说明                              |
| -------- | ----------- | --------------- | -------------------------------------- |
| 4–5GB    | `qwen3-4b`  | 无              | 8B 不作为默认                          |
| 6–11GB   | `qwen3-8b`  | `qwen3-4b`      | 6GB 校验不通过则降 4B                  |
| 12–15GB  | `qwen3-14b` | `qwen3-8b`      | 14B 是质量跃升点                       |
| 16–23GB  | `qwen3-14b` | `qwen3-30b-a3b` | 可选 30B-A3B 仅当 `ram_total_gb >= 32` |
| ≥24GB    | `qwen3-32b` | `qwen3-14b`     | 独显天花板档                           |

### 4.2 CPU / 无独显路线

| 内存总量 | 默认模型     | 可选模型        | 说明                                        |
| -------- | ------------ | --------------- | ------------------------------------------- |
| <8GB     | `no_model`   | 无              | 无法运行，感谢下载                          |
| 8–15GB   | `qwen3-1.7b` | `phi4-mini`     | 低配兜底；Phi 质量更好但较慢                |
| 16–31GB  | `qwen3-4b`   | `qwen3-8b`      | 8B 标注较慢；`cpu_tier=low` 时默认降为 1.7B |
| 32–63GB  | `qwen3-8b`   | `qwen3-14b`     | 14B 标注较慢                                |
| ≥64GB    | `qwen3-14b`  | `qwen3-30b-a3b` | 30B-A3B 仅 RAM≥64GB 且标注较慢              |

---

## 5. 推荐与降档规则

### 5.1 初始推荐

按第 4 节表选出 `default_model`、`optional_models`、`route`。

### 5.2 加载前校验

- GPU 路线：`vram_free_gb >= approx_size_gb + 1.5`
- CPU 路线：`ram_available_gb >= approx_size_gb + 2.0`

默认模型不满足时，沿主降档链向下取第一个满足项：

```text
qwen3-32b → qwen3-14b → qwen3-8b → qwen3-4b → qwen3-1.7b → no_model
```

`qwen3-30b-a3b`、`phi4-mini` 为可选特例，不进入主降档链。可选模型被用户选择时也要单独校验，不满足则提示不可用，不自动替换默认。

### 5.3 路线回退

- GPU 路线降到 `qwen3-4b` 仍不满足 `vram_free` 校验：回退 CPU 路线重新推荐。
- CPU 路线降到 `qwen3-1.7b` 仍不满足：返回 `no_model`。
- 推荐系统不负责启动后 GPU 后端静默回退；该信号由运行模块记录。推荐系统可在 `warnings` 中附通用提示：“如显卡后端不可用，将自动使用 CPU 模式。”

---

## 6. 接口设计

推荐系统提供两个纯函数：

```text
recommend(hw_info) -> Recommendation
resolve_loadable(hw_info, recommendation) -> Recommendation
```

`recommend` 做初档推荐；`resolve_loadable` 做加载前校验并沿降档链返回第一个可加载模型。两者均不产生副作用，可单测。

输出结构：

```json
{
  "status": "ok | no_model",
  "route": "gpu | cpu",
  "default_model": "qwen3-4b",
  "optional_models": ["qwen3-8b"],
  "downgrade_chain": ["qwen3-4b", "qwen3-1.7b"],
  "warnings": ["可选模型速度较慢"],
  "reason": "显存 8GB，默认 Qwen3 8B",
  "user_message": "已根据你的设备自动选择最稳妥的模型：Qwen3 4B。无需设置，点击开始即可。"
}
```

`no_model` 时：

```json
{
  "status": "no_model",
  "route": "cpu",
  "default_model": null,
  "optional_models": [],
  "downgrade_chain": [],
  "warnings": [],
  "reason": "可用内存不足",
  "user_message": "当前设备内存不足，暂无法在本地运行可用模型。感谢下载！建议升级到 8GB 以上内存，或使用云端版本。"
}
```

---

## 7. 模型目录数据结构

推荐系统只引用 `key` 和体积；下载地址、SHA256 由资源模块维护。

```json
{
  "key": "qwen3-4b",
  "display_name": "Qwen3 4B",
  "architecture": "dense",
  "total_params_b": 4,
  "active_params_b": 4,
  "quant": "Q4_K_M",
  "approx_size_gb": 2.5,
  "default_context": 4096
}
```

`model_catalog` 只包含第 3 节 7 个模型。推荐系统不动态搜索、不推荐清单外模型。

---

## 8. 文案规范

- 默认成功：`已根据你的设备自动选择最稳妥的模型：{display_name}。无需设置，点击开始即可。`
- 可选模型：`可选：{display_name}（速度较慢，适合愿意等待）。`
- 降档：`当前显存/内存偏紧，已自动切换到更小模型以保证可运行。`
- GPU 回退通用提示：`如显卡后端不可用，将自动使用 CPU 模式，仍可运行。`
- 无法运行：使用第 6 节 `no_model` 文案。
- 技术错误、DLL 名称、堆栈只进日志，不出现在 `user_message`。

---

## 9. 验收测试矩阵

| 场景                          | 预期                                      |
| ----------------------------- | ----------------------------------------- |
| 无独显，RAM 4GB               | `no_model`，感谢文案                      |
| 无独显，RAM 8GB               | 默认 `qwen3-1.7b`，可选 `phi4-mini`       |
| 无独显，RAM 16GB              | 默认 `qwen3-4b`，可选 `qwen3-8b` 标注较慢 |
| 无独显，RAM 32GB              | 默认 `qwen3-8b`，可选 `qwen3-14b`         |
| 无独显，RAM 64GB              | 默认 `qwen3-14b`，可选 `qwen3-30b-a3b`    |
| 独显 2GB，RAM 8GB             | 回退 CPU，默认 `qwen3-1.7b`               |
| 独显 4GB，RAM 16GB            | 默认 `qwen3-4b`                           |
| 独显 8GB，RAM 16GB            | 默认 `qwen3-8b`；free 不足则降 `qwen3-4b` |
| 独显 12GB，RAM 32GB           | 默认 `qwen3-14b`                          |
| 独显 16GB，RAM 32GB           | 默认 `qwen3-14b`，可选 `qwen3-30b-a3b`    |
| 独显 16GB，RAM 16GB           | 默认 `qwen3-14b`，无可选 30B-A3B          |
| 独显 24GB，RAM 32GB           | 默认 `qwen3-32b`                          |
| GPU 路线降到 4B 仍不满足 free | 回退 CPU 路线                             |
| CPU 路线降到 1.7B 仍不满足    | `no_model`                                |

**完成定义**：两个纯函数实现、表驱动、`model_catalog` 固定 7 项、输出结构稳定、测试矩阵通过、`user_message` 不暴露技术错误。

---

## 10. 待验证锚点

1. 6GB 显存跑 `qwen3-8b` 的实际速度，决定是否把 6GB 档默认降回 4B。
2. 16GB 内存纯 CPU 跑 `qwen3-4b` 是否稳定 ≥5 tok/s，决定 CPU 16GB 档默认是否下移。
3. `vram_free_gb` 校验触发降档的边界是否与实际加载行为一致。

