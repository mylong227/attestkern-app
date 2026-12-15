# 固定源码与既有测试定义索引

以下为历史源码核对数据，不是产品测试执行结果。

```json
{
  "commit": "99cef7d0b5b9224692b1f036f5711ee7d9203496",
  "source_status_clean": true,
  "source_citations": [
    {
      "path": "src/apps/server/modules/delivery.ts",
      "line": 9
    },
    {
      "path": "src/apps/server/services/delivery/DeliveryEnvironmentManager.ts",
      "line": 26
    },
    {
      "path": "src/apps/server/services/delivery/DeliveryInput.ts",
      "line": 22
    },
    {
      "path": "src/apps/server/services/delivery/DeliveryOrderState.ts",
      "line": 9
    },
    {
      "path": "src/apps/server/services/delivery/DeliveryProject.ts",
      "line": 58
    },
    {
      "path": "src/apps/server/services/delivery/DeliveryRepository.ts",
      "line": 51
    },
    {
      "path": "src/apps/server/services/delivery/DeliveryService.ts",
      "line": 15
    },
    {
      "path": "src/apps/server/services/delivery/DeliveryStoredState.ts",
      "line": 9
    },
    {
      "path": "src/apps/server/services/delivery/DeliveryTargetGuard.ts",
      "line": 15
    },
    {
      "path": "src/apps/server/services/delivery/IntegrationService.ts",
      "line": 65
    },
    {
      "path": "src/apps/server/services/delivery/TaskExecutionService.ts",
      "line": 65
    },
    {
      "path": "src/apps/server/services/delivery/TaskReviewService.ts",
      "line": 18
    },
    {
      "path": "src/apps/server/services/delivery/TaskWorkspaceManager.ts",
      "line": 11
    },
    {
      "path": "src/apps/server/services/delivery/VerificationService.ts",
      "line": 17
    },
    {
      "path": "src/apps/server/services/quotaService.ts",
      "line": 94
    },
    {
      "path": "src/apps/server/transport/serverAuthGuard.ts",
      "line": 25
    },
    {
      "path": "src/types/delivery/DeliveryCandidate.ts",
      "line": 7
    },
    {
      "path": "src/types/delivery/DeliveryOrder.ts",
      "line": 6
    },
    {
      "path": "src/types/delivery/DeliveryTask.ts",
      "line": 3
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 51
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 73
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 90
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 104
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 113
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 123
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 149
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 172
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 187
    },
    {
      "path": "tests/DeliveryCenter.test.ts",
      "line": 197
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 34
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 69
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 84
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 91
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 124
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 133
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 140
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 156
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 188
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "line": 206
    },
    {
      "path": "tests/HttpRequestIsolation.test.ts",
      "line": 34
    },
    {
      "path": "web/src/ui/features/delivery/TaskCenterController.ts",
      "line": 24
    },
    {
      "path": "web/test/ApiClientAuth.test.ts",
      "line": 22
    },
    {
      "path": "web/test/CapacityDock.test.ts",
      "line": 99
    },
    {
      "path": "web/test/DeliveryAttention.test.ts",
      "line": 7
    },
    {
      "path": "web/test/DeliveryController.test.ts",
      "line": 13
    }
  ],
  "existing_test_definitions": [
    {
      "path": "tests/DeliveryCenter.test.ts",
      "sha256": "34cbc14ebb800ed3e2393d1c91414ca44e8d1c38f6c6434d27cdc04f221702b3",
      "definitions": [
        {
          "line": 45,
          "title": "DAG input validation rejects cycles, duplicate ids and reserved paths"
        },
        {
          "line": 51,
          "title": "real worktree execution, verification, independent review, candidate acceptance and restart"
        },
        {
          "line": 73,
          "title": "changed upstream invalidates downstream and reruns it with the new artifact"
        },
        {
          "line": 90,
          "title": "paused resource waiter never starts when another order releases capacity"
        },
        {
          "line": 104,
          "title": "verification process owns descendants and records timeout instead of hanging"
        },
        {
          "line": 113,
          "title": "malformed nested persistent state is rejected without overwriting original bytes"
        },
        {
          "line": 118,
          "title": "seal cannot move an unrelated branch after the managed worktree branch changes"
        },
        {
          "line": 123,
          "title": "HTTP host runs three isolated agents concurrently and canceling B preserves A/C"
        },
        {
          "line": 149,
          "title": "paused dependency chain stays paused when upstream completion invalidates downstream"
        },
        {
          "line": 162,
          "title": "early shell exit leaves no background descendant alive"
        },
        {
          "line": 172,
          "title": "cleanup removes worktrees from all saved plan versions and preserves the source repository"
        },
        {
          "line": 187,
          "title": "late plan response after shutdown cannot reopen or overwrite the delivery ledger"
        },
        {
          "line": 197,
          "title": "delivery model forwards retry resets while running and drops them after cancellation"
        }
      ]
    },
    {
      "path": "tests/DeliveryRequirements.test.ts",
      "sha256": "b3d6063795b8bec2a9474dffc6d27ac8dabe786dfd69c587368ff465ee9dbc61",
      "definitions": [
        {
          "line": 34,
          "title": "target drift requires explicit new baseline; candidate retries retain evidence and clear active errors on Chinese/space paths"
        },
        {
          "line": 69,
          "title": "running edits save an isolated next plan and per-order capacity wait is explicit"
        },
        {
          "line": 84,
          "title": "verification distinguishes timeout, excluded checks and subsequent commands not run"
        },
        {
          "line": 91,
          "title": "actual package manager metadata is resolved in the same check environment"
        },
        {
          "line": 96,
          "title": "Windows current-directory command lookup is reflected in executable evidence"
        },
        {
          "line": 103,
          "title": "output-limit termination cannot pass verification even when the process already exited zero"
        },
        {
          "line": 110,
          "title": "process output enforces a byte limit and preserves UTF-8 across separate chunks"
        },
        {
          "line": 118,
          "title": "attempt environments own distinct service ports and temporary files; lockfile preparation never guesses an unlocked install"
        },
        {
          "line": 124,
          "title": "missing and partially reported model usage remain explicit rather than fabricated zero values"
        },
        {
          "line": 133,
          "title": "reconciling an already written task commit does not create a duplicate external write"
        },
        {
          "line": 140,
          "title": "multiple review findings close individually and resolved task/candidate errors do not remain active"
        },
        {
          "line": 156,
          "title": "isolated delivery questions use the server bridge and cancellation settles only their owning session"
        },
        {
          "line": 178,
          "title": "compound commands keep package-manager evidence unresolved across cwd and executable changes"
        },
        {
          "line": 188,
          "title": "ignored dependencies and internal directories do not break snapshots or enter artifacts"
        },
        {
          "line": 206,
          "title": "candidate dependencies and environment are prepared, and archived criteria remain bound to their plan"
        }
      ]
    },
    {
      "path": "tests/HttpRequestIsolation.test.ts",
      "sha256": "89a8db8c12d0bbe36e287b7d4c14c7543e2b5b1b606b853f24a59a946d71fb1d",
      "definitions": [
        {
          "line": 13,
          "title": "不同客户端重复使用同一请求 id 时分别收到自己的响应，字符串 id 原样保留"
        },
        {
          "line": 34,
          "title": "只接受实际工作台来源，拒绝其他回环端口并兼容远程同源和开发代理"
        },
        {
          "line": 49,
          "title": "嵌入工作区贯穿 RPC 和预览，预览来源不能借 Cookie 升级 WebSocket"
        },
        {
          "line": 85,
          "title": "delivery model and integration requests can outlive the ordinary RPC budget without affecting ordinary reads"
        }
      ]
    },
    {
      "path": "web/test/DeliveryController.test.ts",
      "sha256": "005adb9664ea10b89b9cd25a6ea17b79c46be672521e33cc0007f16dcca2e808",
      "definitions": [
        {
          "line": 13,
          "title": "late order A response cannot overwrite newly selected order B"
        },
        {
          "line": 18,
          "title": "background refresh preserves edited plan and its original base version"
        },
        {
          "line": 24,
          "title": "late stop result for order A cannot replace order B"
        },
        {
          "line": 29,
          "title": "workspace change clears previous project selection and detached responses"
        },
        {
          "line": 35,
          "title": "remote HTTP context without randomUUID can create and edit a task draft"
        },
        {
          "line": 43,
          "title": "AI plan generation confirms the edited delivery criteria before requesting tasks"
        }
      ]
    },
    {
      "path": "web/test/DeliveryAttention.test.ts",
      "sha256": "b0146552da7f9fde0a141bcadd349ad5999cab97cc42f5ab043035afa3ce42d3",
      "definitions": [
        {
          "line": 7,
          "title": "delivery attention filters another project session and rechecks ownership before answering"
        },
        {
          "line": 15,
          "title": "a rejected answer remains an error instead of closing the request in the delivery UI"
        }
      ]
    },
    {
      "path": "web/test/ApiClientAuth.test.ts",
      "sha256": "7481545fa553044529c48a00cc0f8b79c068a22cae5e9bef5b9d299f07e90522",
      "definitions": [
        {
          "line": 22,
          "title": "rpc：配置了令牌时附带 Authorization: Bearer 头"
        },
        {
          "line": 35,
          "title": "rpc：无令牌时不附带 Authorization 头"
        },
        {
          "line": 44,
          "title": "fetchMetrics：附带 Authorization: Bearer 头"
        }
      ]
    },
    {
      "path": "web/test/CapacityDock.test.ts",
      "sha256": "18431cc53d6d1094bd65a1588b642ba2944c45589d9897f4aa7022f4a87a3cd4",
      "definitions": [
        {
          "line": 48,
          "title": "① 收起态：音频柱 + 占比；点击向上展开、再点收起"
        },
        {
          "line": 82,
          "title": "② 形状守卫：context.usage 回落成 {} 时不抛错，占比显示 —"
        },
        {
          "line": 99,
          "title": "⑤ 日预算编辑：quota.set 经 UI 可达（2026-11-01 接线收口——服务端能力+客户端包装一直在，缺的就是入口）"
        },
        {
          "line": 127,
          "title": "⑥ 日预算 0 值穿透拦截：UI 与服务端同口径拒非正数（2026-11-01 修）"
        }
      ]
    }
  ],
  "note": "Source hashes and test definitions refer to the pinned CR baseline, not execution of product tests."
}
```
