# 用自定义资源管理器打开

把 DeepSeek Harness 的「在本地打开」（Ctrl+E）改为启动本机部署的自定义资源管理器：

```
D:\APP\资源管理器\资源管理器.exe
```

按钮位置、快捷键和打开流程都不变；只是原本由 Windows 文件资源管理器接收的目录，现在交给这个程序。

## 原理

DSH 内置的 `open-in-app` 主机插件在 Windows 上对「文件资源管理器」使用系统 shell 打开，无法通过 Windows 文件夹关联改到别的程序。这个 bundle 停用内置的 `open-in-app` 行，并注册一组路径相同的本地路由：

- `GET /open-in-app/apps` 只返回 `["explorer"]`
- `POST /open-in-app/open` 校验目录后直接启动 `资源管理器.exe <目录>`

客户端插件 `ui-open-in-app` 不需要改动。

## 配置

`cordis.patch.yml` 里的 `exe` 是启动目标。如果以后把资源管理器挪了位置，改这里即可。

## 恢复

在插件管理里关闭或移除这个 bundle，内置的 `open-in-app` 会随之恢复（也可以编辑 profile 的 `cordis.patch.yml` 去掉对 `open-in-app` 的 `disabled: true` 覆盖）。

## 限制

- 只在 Windows 生效；启动目标目前固定为上面的 exe 路径，路径变化需要改配置。
- 图标路由返回 404，界面显示通用占位图标；不影响按钮和快捷键。
