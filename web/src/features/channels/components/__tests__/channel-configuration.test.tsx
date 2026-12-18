/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { afterEach, expect, test, vi } from 'vitest'

import { Form } from '@/components/ui/form'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import type { TaskPluginOption } from '../../api'
import {
  CHANNEL_FORM_DEFAULT_VALUES,
  buildSettingJSON,
  type ChannelFormValues,
} from '../../lib/channel-form'
import { channelSchema, type Channel } from '../../types'
import { ChannelPluginFields } from '../channel-plugin-fields'
import { ChannelsProvider, useChannels } from '../channels-provider'
import { ChannelMutateDrawer } from '../drawers/channel-mutate-drawer'

const plugins = [
  {
    key: 'video-a',
    name: 'Video A',
    baseUrl: 'https://a.example',
    models: ['video-a-1'],
    upstreams: ['new_api'],
  },
  {
    key: 'video-b',
    name: 'Video B',
    baseUrl: 'https://b.example',
    models: ['video-b-1'],
    upstreams: ['new_api'],
  },
]
const clients: QueryClient[] = []
function Fixture(props: {
  values?: Partial<ChannelFormValues>
  disabled?: boolean
  onSave: (value: ChannelFormValues) => void
}) {
  const form = useForm<ChannelFormValues>({
    defaultValues: {
      ...CHANNEL_FORM_DEFAULT_VALUES,
      type: 61,
      ...props.values,
    },
  })
  const channelType = useWatch({ control: form.control, name: 'type' })
  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(props.onSave)}>
        <ChannelPluginFields
          channelType={channelType}
          disabled={props.disabled ?? false}
        />
        <label>
          Base URL
          <input {...form.register('base_url')} />
        </label>
        <label>
          Models
          <input {...form.register('models')} />
        </label>
        <button type='submit'>Save</button>
      </form>
    </Form>
  )
}
function mount(values: Partial<ChannelFormValues> = {}, disabled = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  clients.push(client)
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: plugins } })
  const save = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <Fixture values={values} disabled={disabled} onSave={save} />
    </QueryClientProvider>
  )
  return { save, get, user: userEvent.setup() }
}
afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  vi.restoreAllMocks()
})

test('selecting a plugin prefills its models and default URL and saves an explicit binding', async () => {
  const { user, save } = mount()
  const selector = screen.getByRole('combobox')
  await user.click(selector)
  await user.click(await screen.findByRole('option', { name: 'Video A' }))
  expect(screen.getByLabelText('Base URL')).toHaveValue('https://a.example')
  expect(screen.getByLabelText('Models')).toHaveValue('video-a-1')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(JSON.parse(buildSettingJSON(save.mock.calls[0][0]))).toMatchObject({
    task_plugin_key: 'video-a',
  })
})

test('changing a plugin preserves a custom URL and credentials while replacing the plugin models', async () => {
  const { user, save } = mount({
    task_plugin_key: 'video-a',
    base_url: 'https://custom.example',
    key: 'private-key',
    models: 'custom-model',
  })
  await user.click(screen.getByRole('combobox'))
  await user.click(await screen.findByRole('option', { name: 'Video B' }))
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(save.mock.calls[0][0]).toMatchObject({
    base_url: 'https://custom.example',
    key: 'private-key',
    models: 'video-b-1',
  })
})

test('an unchanged plugin preserves custom model selections when saving', async () => {
  const { user, save } = mount({
    task_plugin_key: 'video-a',
    models: 'custom-model',
  })
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(save.mock.calls[0][0]).toMatchObject({
    task_plugin_key: 'video-a',
    models: 'custom-model',
  })
})

test('a locked plugin binding does not load credentials-related plugin options', () => {
  const { get } = mount({}, true)
  expect(get).not.toHaveBeenCalled()
  expect(screen.getByRole('combobox')).toBeDisabled()
})

test('Ollama compatibility and Responses WebSocket changes save independently of the fork transport', async () => {
  const { user, save } = mount({ type: 23 })
  await user.click(
    screen.getByRole('switch', {
      name: 'Use OpenAI-compatible Ollama chat API',
    })
  )
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(save.mock.calls[0][0].ollama_openai_chat).toBe(true)
})

const accountPlugin: TaskPluginOption = {
  key: 'acct',
  name: 'Account Plugin',
  icon: 'text:AP',
  baseUrl: 'https://acct.example',
  models: ['acct-model'],
  task: false,
  provider: true,
  login: true,
}

const originalAuth = useAuthStore.getState().auth

afterEach(() => {
  useAuthStore.setState({ auth: originalAuth })
  localStorage.removeItem('channel-advanced-settings-expanded')
})

function DrawerHarness(props: { currentRow?: Channel }) {
  return (
    <ChannelsProvider>
      <DrawerContents currentRow={props.currentRow} />
    </ChannelsProvider>
  )
}

function DrawerContents(props: { currentRow?: Channel }) {
  const [open, setOpen] = useState(true)
  const { setCurrentRow } = useChannels()
  useEffect(() => {
    setCurrentRow(props.currentRow ?? null)
  }, [props.currentRow, setCurrentRow])
  return (
    <ChannelMutateDrawer
      open={open}
      onOpenChange={setOpen}
      currentRow={props.currentRow}
    />
  )
}

function mountDrawer(plugin: TaskPluginOption, currentRow?: Channel) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  clients.push(client)
  useAuthStore.setState({
    auth: {
      ...originalAuth,
      user: { id: 1, username: 'root', role: ROLE.SUPER_ADMIN },
    },
  })
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/task_plugin_options') {
      return { data: { success: true, data: [plugin] } }
    }
    if (url === '/api/channel/42') {
      return { data: { success: true, data: currentRow } }
    }
    if (url === '/api/channel/fetch_models/42') {
      return { data: { success: true, data: ['upstream-model'] } }
    }
    if (url === '/api/channel/42/plugin_credentials') {
      return {
        data: {
          success: true,
          data: {
            items: [
              {
                index: 0,
                label: 'user@example.test',
                account_id: 'acct_1',
                needs_login: true,
              },
            ],
          },
        },
      }
    }
    if (url === '/api/group/') {
      return { data: { success: true, data: ['default'] } }
    }
    if (url === '/api/channel/default_base_urls') {
      return { data: { success: true, data: {} } }
    }
    return { data: { success: true, data: [] } }
  })
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterContextProvider router={router}>
        <DrawerHarness currentRow={currentRow} />
      </RouterContextProvider>
    </QueryClientProvider>
  )
  return userEvent.setup()
}

function pluginChannel(
  plugin: TaskPluginOption,
  setting: Record<string, unknown> = {}
) {
  return channelSchema.parse({
    id: 42,
    name: 'Existing channel',
    type: 61,
    key: '',
    status: 1,
    created_time: 1,
    test_time: 0,
    response_time: 0,
    balance_updated_time: 0,
    models: plugin.models.join(','),
    group: 'default',
    base_url: plugin.baseUrl,
    setting: JSON.stringify({ task_plugin_key: plugin.key, ...setting }),
  })
}

test('a saved login plugin reauthenticates its selected account from the channel drawer', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: {
      success: true,
      data: {
        flow: 'flow-1',
        step: { type: 'redirect', url: 'https://acct.example/authorize' },
      },
    },
  })
  const user = mountDrawer(accountPlugin, pluginChannel(accountPlugin))
  expect(await screen.findByText('user@example.test')).toBeVisible()
  expect(screen.queryByLabelText('API Key *')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Log in again' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Log in again to Account Plugin',
  })
  expect(
    await within(dialog).findByRole('link', { name: 'Open sign-in page' })
  ).toBeVisible()
  expect(post).toHaveBeenCalledWith(
    '/api/channel/42/plugin_login',
    { key_index: 0 },
    expect.anything()
  )
})

test('a provider route can be switched off and saved without changing the plugin binding', async () => {
  const plugin = {
    ...accountPlugin,
    login: false,
    relayRoutes: [
      {
        key: 'responses',
        incoming_path: '/v1/responses',
        upstream_path: '/v1/responses',
        default_enabled: true,
      },
    ],
  }
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = mountDrawer(plugin, pluginChannel(plugin))
  const routes = await screen.findByRole('group', { name: 'Plugin routes' })
  const toggle = within(routes).getByRole('switch')
  expect(toggle).toBeChecked()
  await user.click(toggle)
  await user.click(screen.getByRole('button', { name: 'Update Channel' }))
  await waitFor(() => expect(put).toHaveBeenCalled())
  const payload = put.mock.calls[0]?.[1] as {
    setting: string
    settings: string
  }
  expect(JSON.parse(payload.setting)).toMatchObject({
    task_plugin_key: plugin.key,
  })
  expect(JSON.parse(payload.settings)).toMatchObject({
    plugin_routes: { responses: false },
  })
})

test.each(['create', 'edit'] as const)(
  'VolcEngine %s exposes upstream discovery and lets users select fetched models',
  async (mode) => {
    const channel = channelSchema.parse({
      id: 42,
      name: 'Existing channel',
      type: 45,
      key: '',
      status: 1,
      created_time: 1,
      test_time: 0,
      response_time: 0,
      balance_updated_time: 0,
      models: 'existing-model',
      group: 'default',
      base_url: 'https://ark.cn-beijing.volces.com',
    })
    const post = vi.spyOn(api, 'post').mockResolvedValue({
      data: { success: true, data: ['upstream-model'] },
    })
    const user = mountDrawer(
      accountPlugin,
      mode === 'edit' ? channel : undefined
    )
    if (mode === 'create') {
      await user.click(screen.getByPlaceholderText('Search channel type...'))
      await user.click(
        await screen.findByRole('option', { name: 'VolcEngine' })
      )
      fireEvent.change(screen.getByLabelText('API Key *'), {
        target: { value: 'test-key' },
      })
    } else {
      await screen.findByDisplayValue('Existing channel')
    }
    const fetch = screen.getByRole('button', { name: 'Fetch from Upstream' })
    expect(fetch).toBeEnabled()
    await user.click(fetch)
    await user.click(
      await screen.findByRole('checkbox', { name: 'upstream-model' })
    )
    await user.click(screen.getByRole('button', { name: 'Save Models' }))
    expect(screen.getByRole('button', { name: 'upstream-model' })).toBeVisible()
    if (mode === 'create') {
      expect(post).toHaveBeenCalledWith(
        '/api/channel/fetch_models',
        expect.objectContaining({
          type: 45,
          key: 'test-key',
          base_url: 'https://ark.cn-beijing.volces.com',
        }),
        expect.anything()
      )
    } else {
      expect(api.get).toHaveBeenCalledWith(
        '/api/channel/fetch_models/42',
        expect.anything()
      )
      expect(post).not.toHaveBeenCalled()
    }
  }
)
