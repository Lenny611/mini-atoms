# 001 · mini-atoms 平台采用 Next.js 全栈架构

**状态** 已采纳 · **决策日期** 2026-12-21

## 决策

mini-atoms 平台使用 Next.js 和 TypeScript，在同一个工程中开发工作台、后端 API 和 Agent 执行流程。后端 API 使用 Next.js Route Handlers。

本决策仅适用于平台自身。Agent 为用户生成的应用采用什么前端框架、如何编译和运行预览，另行讨论。

## 背景

MVP 的开发时间为 6–8 小时。平台需要支持用户通过对话生成和修改应用、交互式预览、项目与版本管理，以及按应用限制模型用量和统计消耗。选型优先考虑首次跑通这些流程所需的开发和联调时间。

## 方案对比

| 维度 | 方案 A · Next.js 全栈（已选） | 方案 B · React + FastAPI 前后端分离 |
| --- | --- | --- |
| 平台前端 | Next.js + React + TypeScript | React + Vite + TypeScript |
| 后端 API | Next.js Route Handlers | Python + FastAPI |
| Agent 实现 | TypeScript，与后端共用运行环境 | Python，可直接使用 Python 生态中的 Agent 工具 |
| 开发与联调 | 一个工程，前后端可共享任务事件、项目和版本的类型定义 | 分别启动前后端，需保持 TypeScript 类型与 Python 数据模型一致 |
| 部署 | 平台页面和 API 一起部署 | 前后端分别构建和部署，后端可独立扩容 |

## 选择理由与代价

当前没有确定的 Python 专属依赖。选择方案 A 可以减少跨语言接口维护和服务配置工作，把有限的开发时间留给代码生成、运行验证和持续修改。

初期 Agent 与平台 API 共用运行环境，长时间生成任务可能受到部署环境的请求时限影响。如果后续需要独立扩容、可靠的后台任务执行或 Python 专属工具，再评估拆分 Agent 服务。
