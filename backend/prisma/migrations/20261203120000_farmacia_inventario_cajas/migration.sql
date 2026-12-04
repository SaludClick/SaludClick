ALTER TABLE medicamentos
  ADD COLUMN unidades_por_caja integer,
  ADD COLUMN stock_minimo_cajas integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT medicamentos_unidades_por_caja_positivo
    CHECK (unidades_por_caja IS NULL OR unidades_por_caja > 0),
  ADD CONSTRAINT medicamentos_stock_minimo_cajas_no_negativo
    CHECK (stock_minimo_cajas >= 0),
  ADD CONSTRAINT medicamentos_stock_minimo_unidades_valido
    CHECK (unidades_por_caja IS NULL OR stock_minimo_cajas = 0 OR
      unidades_por_caja::bigint * stock_minimo_cajas <= 2147483647);
