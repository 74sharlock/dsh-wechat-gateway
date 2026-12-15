/** bot 的基本设定：名字、模型、推理等级、人格。 */
import { S, TONE } from '../theme.js'
import { makeAtoms } from '../ui/atoms.js'

export function renderBotBasic(React, props) {
  const { Field } = makeAtoms(React)
  const { config, patch, persona, setPersona, personaPath, modelGroups, nameMissing } = props

  const nameField = React.createElement(
    Field,
    {
      label: 'bot 名字',
      hint: '每轮对话都会告诉 bot「你叫什么」，与人格文件里写的内容无关',
    },
    React.createElement('input', {
      style: { ...S.input, borderColor: nameMissing ? TONE.error.border : undefined },
      value: config.botName || '',
      placeholder: nameMissing ? '必填：给 bot 起个名字，例如：小助手' : '给 bot 起个名字，例如：小助手',
      onChange: (e) => patch('botName', e.target.value),
    })
  )

  // 模型：分组下拉（跟聊天框一致：按 provider 分组、当前项选中）
  const modelField = React.createElement(
    Field,
    {
      label: '模型',
      hint:
        modelGroups.length > 0
          ? '留空就用默认模型，也可以在这里指定别的'
          : '没能读到模型目录（宿主 llm 服务不可用），这里可手动填写',
    },
    modelGroups.length > 0
      ? React.createElement(
          'select',
          {
            style: { ...S.input, minWidth: 300 },
            value: (config.chatProvider || '') + '|' + (config.chatModel || ''),
            onChange: (e) => {
              const [provider, ...rest] = e.target.value.split('|')
              patch('chatProvider', provider)
              patch('chatModel', rest.join('|'))
            },
          },
          React.createElement('option', { value: '|' }, '（用默认模型）'),
          modelGroups.map((group) =>
            React.createElement(
              'optgroup',
              { key: group.provider, label: group.provider },
              group.models.map((m) =>
                React.createElement(
                  'option',
                  { key: group.provider + '|' + m.id, value: group.provider + '|' + m.id },
                  m.name || m.id
                )
              )
            )
          )
        )
      : React.createElement(
          'span',
          { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
          React.createElement('input', {
            style: { ...S.input, minWidth: 170 },
            value: config.chatProvider || '',
            placeholder: 'provider',
            onChange: (e) => patch('chatProvider', e.target.value),
          }),
          React.createElement('input', {
            style: { ...S.input, minWidth: 140 },
            value: config.chatModel || '',
            placeholder: 'model',
            onChange: (e) => patch('chatModel', e.target.value),
          })
        )
  )

  // 推理等级：跟聊天框一样四档
  const effortField = React.createElement(
    Field,
    {
      label: '推理等级',
      hint: 'Off 不思考（最快最省，适合闲聊）· Low 轻思考（日常够用）· High 深思考（复杂问题更准）· Max 最强推理（难题和多步任务，最慢最贵）',
    },
    React.createElement(
      'select',
      {
        style: { ...S.input, minWidth: 120 },
        value: config.chatReasoningEffort || 'low',
        onChange: (e) => patch('chatReasoningEffort', e.target.value),
      },
      [
        ['off', 'Off'],
        ['low', 'Low'],
        ['high', 'High'],
        ['max', 'Max'],
      ].map(([v, l]) => React.createElement('option', { key: v, value: v }, l))
    )
  )

  const personaField = React.createElement(
    'div',
    { key: 'persona' },
    React.createElement(
      'div',
      { style: S.labelWrap },
      React.createElement('span', { style: S.labelText }, '人格设定'),
      React.createElement(
        'small',
        { style: S.hint },
        personaPath ? '保存后写入：' + personaPath : '保存后写入人格文件'
      )
    ),
    React.createElement('textarea', {
      style: S.area,
      value: persona,
      placeholder: '在这里写 bot 的性格、说话方式、身份背景…',
      onChange: (e) => setPersona(e.target.value),
      spellCheck: false,
    })
  )

  return [nameField, modelField, effortField, personaField]
}
