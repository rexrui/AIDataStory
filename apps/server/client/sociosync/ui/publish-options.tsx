import React from 'react'
import { publishOptions, publishStates, type PublishOptions } from '../publish-options.ts'

export function PublishOptionsForm({
  value,
  change,
}: {
  value?: PublishOptions
  change?: (value: PublishOptions) => void
}) {
  return (
    <fieldset className="publish-options">
      <legend>发布前核对 · 个人记录</legend>
      <p>按本篇情况核对，在微信后台手工设置。同步草稿不会代填这些项目。</p>
      {Object.entries(publishOptions).map(([key, label]) => {
        const k = key as keyof PublishOptions
        return change ? (
          <label key={key}>
            {label}
            <select
              value={value?.[k] ?? publishStates[0]}
              onChange={(e) => change({ ...value, [k]: e.target.value })}
            >
              {publishStates.map((state) => (
                <option key={state}>{state}</option>
              ))}
            </select>
          </label>
        ) : (
          <div key={key}>
            {label} · {value?.[k] ?? publishStates[0]}
          </div>
        )
      })}
    </fieldset>
  )
}
