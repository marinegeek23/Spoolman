import { Edit, useForm, useSelect } from "@refinedev/antd";
import { HttpError, useTranslate } from "@refinedev/core";
import {
  Alert,
  Col,
  ColorPicker,
  DatePicker,
  Form,
  Input,
  InputNumber,
  message,
  Radio,
  Row,
  Select,
  Typography,
} from "antd";
import TextArea from "antd/es/input/TextArea";
import dayjs from "dayjs";
import { useEffect, useState } from "react";
import { AssistButton, useAssistHighlight } from "../../components/assistModal";
import { ExtraFieldFormItem, ParsedExtras, StringifiedExtras } from "../../components/extraFields";
import { MultiColorPicker } from "../../components/multiColorPicker";
import { formatNumberOnUserInput, numberParser, numberParserAllowEmpty } from "../../utils/parsing";
import { EntityType, useGetFields } from "../../utils/queryFields";
import { getCurrencySymbol, useCurrency } from "../../utils/settings";
import { IFilamentType } from "../filament_types/model";
import { IVendor } from "../vendors/model";
import { FilamentAssistModal } from "./assist";
import { IFilament, IFilamentParsedExtras } from "./model";

/*
The API returns the extra fields as JSON values, but we need to parse them into their real types
in order for Ant design's form to work properly. ParsedExtras does this for us.
We also need to stringify them again before sending them back to the API, which is done by overriding
the form's onFinish method. Form.Item's normalize should do this, but it doesn't seem to work.
*/

export const FilamentEdit = () => {
  const t = useTranslate();
  const [messageApi, contextHolder] = message.useMessage();
  const [hasChanged, setHasChanged] = useState(false);
  const extraFields = useGetFields(EntityType.filament);
  const currency = useCurrency();
  const [colorType, setColorType] = useState<"single" | "multi">("single");
  const [isAssistOpen, setIsAssistOpen] = useState(false);
  const assist = useAssistHighlight();

  const { form, formProps, saveButtonProps } = useForm<IFilament, HttpError, IFilament, IFilament>({
    liveMode: "manual",
    onLiveEvent() {
      messageApi.warning(t("filament.form.filament_updated"));
      setHasChanged(true);
    },
  });

  // Get vendor selection options
  const { selectProps } = useSelect<IVendor>({
    resource: "vendor",
    optionLabel: "name",
    pagination: { mode: "off" },
  });

  const { selectProps: filamentTypeSelect, query: filamentTypeQuery } = useSelect<IFilamentType>({
    resource: "filament_type",
    optionLabel: "name",
    pagination: { mode: "off" },
  });

  // Add the vendor_id field to the form
  if (formProps.initialValues) {
    formProps.initialValues["vendor_id"] = formProps.initialValues["vendor"]?.id;
    formProps.initialValues = ParsedExtras(formProps.initialValues);
  }

  // Update colorType state
  useEffect(() => {
    if (formProps.initialValues?.multi_color_hexes) {
      setColorType("multi");
    } else {
      setColorType("single");
    }
  }, [formProps.initialValues?.multi_color_hexes]);

  // When filament types load, pre-select the one matching the current material value
  useEffect(() => {
    if (!filamentTypeQuery.data?.data || !formProps.initialValues?.material) return;
    const match = filamentTypeQuery.data.data.find(
      (ft) => ft.name.toLowerCase() === (formProps.initialValues?.material as string)?.toLowerCase(),
    );
    if (match) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (form as any).setFieldValue("filament_type_id", match.id);
    }
  }, [filamentTypeQuery.data?.data]);

  const handleFilamentTypeChange = (value: number | undefined) => {
    if (!value) return;
    const ft = filamentTypeQuery.data?.data?.find((item) => item.id === value);
    if (!ft) return;
    form.setFieldValue("material", ft.name);
    if (ft.density) form.setFieldValue("density", ft.density);
    if (ft.settings_extruder_temp) form.setFieldValue("settings_extruder_temp", ft.settings_extruder_temp);
    if (ft.settings_bed_temp) form.setFieldValue("settings_bed_temp", ft.settings_bed_temp);
  };

  // Override the form's onFinish method to stringify the extra fields
  const originalOnFinish = formProps.onFinish;
  formProps.onFinish = (allValues: IFilamentParsedExtras) => {
    if (allValues !== undefined && allValues !== null) {
      if (colorType == "single") {
        allValues.multi_color_hexes = "";
      }
      const stringifiedAllValues = StringifiedExtras<IFilamentParsedExtras>(allValues);
      originalOnFinish?.({
        extra: {},
        ...stringifiedAllValues,
      });
    }
  };

  return (
    <Edit
      saveButtonProps={saveButtonProps}
      headerButtons={({ defaultButtons }) => (
        <>
          <AssistButton onClick={() => setIsAssistOpen(true)} />
          {defaultButtons}
        </>
      )}
    >
      {contextHolder}
      <FilamentAssistModal
        open={isAssistOpen}
        onClose={() => setIsAssistOpen(false)}
        form={form}
        vendors={(selectProps.options ?? []) as { label: string; value: number }[]}
        filamentTypes={filamentTypeQuery.data?.data ?? []}
        currency={currency}
        colorType={colorType}
        setColorType={setColorType}
        onFilled={assist.highlight}
      />
      <Form {...formProps} layout="vertical">
        <Form.Item label={t("filament.fields.id")} name={["id"]} rules={[{ required: true }]}>
          <Input readOnly disabled />
        </Form.Item>
        <Form.Item
          label={t("filament.fields.registered")}
          name={["registered"]}
          rules={[{ required: true }]}
          getValueProps={(value) => ({
            value: value ? dayjs(value) : undefined,
          })}
        >
          <DatePicker disabled showTime format="YYYY-MM-DD HH:mm:ss" />
        </Form.Item>
        <Form.Item
          label={t("filament.fields.vendor")}
          className={assist.cls("vendor_id")}
          name={["vendor_id"]}
          rules={[{ required: false }]}
          normalize={(value) => (value === undefined ? null : value)}
        >
          <Select
            {...selectProps}
            allowClear
            filterSort={(a, b) =>
              a?.label && b?.label
                ? (a.label as string).localeCompare(b.label as string, undefined, { sensitivity: "base" })
                : 0
            }
            filterOption={(input, option) =>
              typeof option?.label === "string" && option?.label.toLowerCase().includes(input.toLowerCase())
            }
          />
        </Form.Item>
        <Form.Item
          label={t("filament.fields.material")}
          help={t("filament.fields_help.material")}
          className={assist.cls("filament_type_id")}
          name={["filament_type_id"]}
          rules={[{ required: false }]}
        >
          <Select
            {...filamentTypeSelect}
            allowClear
            placeholder="Select a material type"
            filterOption={(input, option) =>
              typeof option?.label === "string" && option.label.toLowerCase().includes(input.toLowerCase())
            }
            onChange={handleFilamentTypeChange as (value: unknown) => void}
          />
        </Form.Item>
        <Form.Item name={["material"]} hidden>
          <Input />
        </Form.Item>
        <Form.Item label={t("filament.fields.color_hex")}>
          <Radio.Group
            onChange={(value) => setColorType(value.target.value)}
            defaultValue={colorType}
            value={colorType}
          >
            <Radio.Button value={"single"}>{t("filament.fields.single_color")}</Radio.Button>
            <Radio.Button value={"multi"}>{t("filament.fields.multi_color")}</Radio.Button>
          </Radio.Group>
        </Form.Item>
        {colorType == "single" && (
          <Form.Item
            className={assist.cls("color_hex")}
            name={"color_hex"}
            rules={[{ required: false }]}
            getValueFromEvent={(e) => e?.toHex()}
          >
            <ColorPicker format="hex" />
          </Form.Item>
        )}
        {colorType == "multi" && (
          <Form.Item
            className={assist.cls("multi_color_direction")}
            name={"multi_color_direction"}
            help={t("filament.fields_help.multi_color_direction")}
            rules={[{ required: true }]}
            initialValue={"coaxial"}
          >
            <Radio.Group>
              <Radio.Button value={"coaxial"}>{t("filament.fields.coaxial")}</Radio.Button>
              <Radio.Button value={"longitudinal"}>{t("filament.fields.longitudinal")}</Radio.Button>
            </Radio.Group>
          </Form.Item>
        )}
        {colorType == "multi" && (
          <Form.Item
            className={assist.cls("multi_color_hexes")}
            name={"multi_color_hexes"}
            rules={[{ required: false }]}
          >
            <MultiColorPicker min={2} max={14} />
          </Form.Item>
        )}
        <Form.Item
          label={t("filament.fields.name")}
          help={t("filament.fields_help.name")}
          className={assist.cls("name")}
          name={["name"]}
          rules={[{ required: false }]}
        >
          <Input maxLength={64} />
        </Form.Item>
        <Row gutter={24}>
          <Col xs={24} sm={12}>
            <Form.Item
              label={t("filament.fields.density")}
              className={assist.cls("density")}
              name={["density"]}
              rules={[{ required: true, type: "number", min: 0, max: 100 }]}
            >
              <InputNumber
                addonAfter="g/cm³"
                precision={2}
                formatter={formatNumberOnUserInput}
                parser={numberParser}
                style={{ width: "100%" }}
              />
            </Form.Item>
            <Form.Item
              label={t("filament.fields.diameter")}
              className={assist.cls("diameter")}
              name={["diameter"]}
              rules={[{ required: true, type: "number", min: 0, max: 10 }]}
            >
              <InputNumber
                addonAfter="mm"
                precision={2}
                formatter={formatNumberOnUserInput}
                parser={numberParser}
                style={{ width: "100%" }}
              />
            </Form.Item>
            <Form.Item
              label={t("filament.fields.weight")}
              help={t("filament.fields_help.weight")}
              className={assist.cls("weight")}
              name={["weight"]}
              rules={[{ required: false, type: "number", min: 0 }]}
            >
              <InputNumber addonAfter="g" precision={1} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              label={t("filament.fields.spool_weight")}
              help={t("filament.fields_help.spool_weight")}
              className={assist.cls("spool_weight")}
              name={["spool_weight"]}
              rules={[{ required: false, type: "number", min: 0 }]}
            >
              <InputNumber addonAfter="g" precision={1} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item
              label={t("filament.fields.price")}
              help={t("filament.fields_help.price")}
              className={assist.cls("price")}
              name={["price"]}
              rules={[{ required: false, type: "number", min: 0 }]}
            >
              <InputNumber
                addonAfter={getCurrencySymbol(undefined, currency)}
                precision={2}
                formatter={formatNumberOnUserInput}
                parser={numberParserAllowEmpty}
                style={{ width: "100%" }}
              />
            </Form.Item>
            <Form.Item
              label={t("filament.fields.settings_extruder_temp")}
              className={assist.cls("settings_extruder_temp")}
              name={["settings_extruder_temp"]}
              rules={[{ required: false, type: "number", min: 0 }]}
            >
              <InputNumber addonAfter="°C" precision={0} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              label={t("filament.fields.settings_bed_temp")}
              className={assist.cls("settings_bed_temp")}
              name={["settings_bed_temp"]}
              rules={[{ required: false, type: "number", min: 0 }]}
            >
              <InputNumber addonAfter="°C" precision={0} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item label={t("filament.fields.external_id")} name={["external_id"]} rules={[{ required: false }]}>
              <Input maxLength={64} />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item label={t("filament.fields.comment")} name={["comment"]} rules={[{ required: false }]}>
          <TextArea maxLength={1024} />
        </Form.Item>
        <Typography.Title level={5}>{t("settings.extra_fields.tab")}</Typography.Title>
        {extraFields.data?.map((field, index) => (
          <ExtraFieldFormItem key={index} field={field} />
        ))}
      </Form>
      {hasChanged && <Alert description={t("filament.form.filament_updated")} type="warning" showIcon />}
    </Edit>
  );
};

export default FilamentEdit;
