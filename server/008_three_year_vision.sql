ALTER TABLE ai_vision_permissions
  ADD COLUMN allow_three_year_write boolean NOT NULL DEFAULT false;

ALTER TABLE ai_vision_edits
  ADD COLUMN field text NOT NULL DEFAULT 'longVision'
    CHECK (field IN ('longVision', 'personalVision', 'careerVision')),
  ADD COLUMN before_items jsonb,
  ADD COLUMN after_items jsonb;
